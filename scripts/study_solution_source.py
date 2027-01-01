"""Detect solution sources and guard Word question/solution alignment before import.

The desktop importer parses the original DOCX again and owns the canonical
rich content and media. These read-only helpers never return binary payloads.
"""
from contextlib import redirect_stderr, redirect_stdout
import io
from pathlib import Path
import re
import sys
import zipfile
from xml.etree import ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
for directory in (ROOT / 'modules/question-bank/parsers', ROOT / 'public/parsers'):
    if str(directory) not in sys.path:
        sys.path.insert(0, str(directory))

import parse_study_lecture as lecture

# parse_word is also a CLI and wraps the process's standard streams at import.
# Do not replace the desktop job's output and status pipes.
with redirect_stdout(io.TextIOWrapper(io.BytesIO())), redirect_stderr(io.TextIOWrapper(io.BytesIO())):
    import parse_word as word
    import topic_collection as topic

SOLUTION = re.compile(r'【(?:详解|解析|分析|解答)】')
MAX_QUESTIONS = 500


def _document(path):
    path = Path(path)
    if path.suffix.lower() != '.docx' or path.name.startswith('~$') or path.stat().st_size > 128 * 1024**2:
        raise ValueError('请选择有效的 DOCX 正文。')
    return path


def classify_source(path):
    """Use Word structure, never a topic name or a file name as proof of solutions."""
    path = _document(path)
    if '讲义' in path.stem:
        return 'lecture'
    with zipfile.ZipFile(path) as archive:
        body = lecture.read_xml(archive, 'word/document.xml').find(lecture.W + 'body')
        lists = lecture.Numbering(lecture.read_xml(archive, 'word/numbering.xml', True),
                                  lecture.read_xml(archive, 'word/styles.xml', True))
    if lecture.scan_lecture(body, lists)['questions']:
        return 'lecture'
    lines = [lecture.visible_text(p).strip() for p, row, *_ in lecture.word_paragraphs(body) if row is None]
    lines = [s for s in lines if s]
    if any('讲义' in s for s in lines[:2]):
        return 'lecture'
    prompts, solutions = word.split_answer_section(lines)
    numbered = any(word.extract_question_number(s)[0] is not None for s in prompts)
    if numbered and solutions and any(SOLUTION.search(s) for s in solutions):
        return 'exam'
    if not solutions and numbered and any(topic.ANALYSIS.match(s) for s in lines):
        return 'topic'
    return 'lecture'


def _check_exam(lines):
    """Neither by_index fallback nor duplicate numbers may resolve an automatic match."""
    prompts, solutions = word.split_answer_section(lines)
    questions = word.parse_exam_question_block(prompts)
    answers = word.parse_exam_answer_blocks(solutions)
    parsed_numbers = [item['number'] for item in questions]
    # The native parser can append an unexpected question number to the
    # preceding stem instead of starting another question.
    raw_numbers = [n for s in prompts if not word.is_exam_section_heading(s)
                   if (n := word.extract_question_number(s.strip())[0]) is not None]
    answer_numbers = [item['number'] for item in answers]
    if (not parsed_numbers or raw_numbers != parsed_numbers or min(parsed_numbers) <= 0
            or len(set(parsed_numbers)) != len(parsed_numbers)
            or sorted(parsed_numbers) != sorted(answer_numbers)):
        raise ValueError('试卷题号与参考答案未能逐题唯一对应，请核对缺号或重复编号。')

    # The generic exam parser accepts any bracketed heading as analysis.
    # A knowledge-point heading by itself is not a solution.
    number = None
    explicit = set()
    for line in solutions:
        n, _ = word.extract_question_number(line.strip())
        if n is not None:
            number = n
        if SOLUTION.search(line):
            explicit.add(number)
    by_number = {q['number']: q for q in questions}
    for answer in answers:
        number = answer['number']
        if answer['explanation'] and number not in explicit:
            raise ValueError('试卷存在缺少明确解析标记的内容，请核对解析边界。')
        labels = [sub['title'] for sub in by_number[number]['sub_questions']]
        supplied = [sub['label'] for sub in answer['sub_answers']]
        if len(set(supplied)) != len(supplied) or any(labels.count(label) != 1 for label in supplied):
            raise ValueError('试卷小题与答案编号无法唯一对应。')


def _questions(path, source_type):
    rows = word.read_docx_token_rich_blocks(path, collapse_tables=True)
    lines = [row['text'] for row in rows]
    if source_type == 'exam':
        _check_exam(lines)
        return word.parse_exam_questions(lines, '', rows)
    if source_type == 'topic':
        questions, report = topic.parse_rows(rows)
        skipped = {n for group in report['skipped_groups'] for n in group['numbers']}
        kept = [q for q in questions if q['number'] not in skipped]
        # An unexpected question number can otherwise end up inside the
        # preceding topic's analysis. Ignore the parser's skipped joint keys.
        observed = [int(m[1]) for s in lines if not word.is_exam_section_heading(s)
                    if (m := topic.NUMBER.match(s.strip())) and int(m[1]) not in skipped]
        if observed != [q['number'] for q in kept]:
            raise ValueError('题集编号异常或与解题步骤重复，请核对解析边界。')
        return kept
    comments = word.read_docx_token_rich_blocks(path, 'word/comments.xml')
    numbered = word.extract_numbered_items_from_xml(path, rows, comments)
    return word.parse_lecture_numbered_items(numbered, word.derive_topic_from_filename(str(path)))


def read_questions(path, source_type=None):
    """Return proofreading fields in the exact order used by desktop intake."""
    try:
        path = _document(path)
        source_type = source_type or classify_source(path)
        if source_type not in ('lecture', 'exam', 'topic'):
            raise ValueError('无法确定资料类型。')
        questions = _questions(path, source_type)
        if len(questions) > MAX_QUESTIONS:
            raise ValueError('单份资料最多支持 500 题。')
        if source_type != 'lecture' and not any(q.get('analysis', '').strip() for q in questions):
            raise ValueError('这份资料未找到可明确归属的解析。')
        result = []
        for q in questions:
            row = {field: q[field] for field in ('stem', 'options', 'sub_questions', 'answer',
                                                 'analysis', 'lecture_source') if field in q}
            row['number'] = q.get('number') or (q.get('lecture_source') or {}).get('number')
            result.append(row)
        return result
    except (OSError, ET.ParseError, KeyError, zipfile.BadZipFile, RuntimeError) as exc:
        raise ValueError('无法读取解析来源，请检查 DOCX 文件是否完整。') from exc


def validate_source(path, source_type):
    """Recheck the chosen supplement role against the original before building a batch."""
    try:
        if source_type not in ('exam', 'topic') or classify_source(path) != source_type:
            raise ValueError('资料内容与指定的题集或试卷类型不符。')
        if Path(path).stat().st_size > 64 * 1024**2:
            raise ValueError('单份题集或试卷超过 64 MiB。')
        read_questions(path, source_type)
    except (OSError, ET.ParseError, KeyError, zipfile.BadZipFile, RuntimeError) as exc:
        raise ValueError('无法读取解析来源，请检查 DOCX 文件是否完整。') from exc
