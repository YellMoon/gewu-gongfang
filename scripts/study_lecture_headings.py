"""Read the Word outline, keeping its titles separate from question content."""
from pathlib import Path
import re
import sys
import zipfile

HERE = Path(__file__).resolve().parent
for directory in (HERE, HERE.parent / 'modules/question-bank/parsers'):
    if directory.is_dir() and str(directory) not in sys.path:
        sys.path.insert(0, str(directory))

import parse_study_lecture as lecture
import study_combinations as combos

W = lecture.W
NUM = r'[一二三四五六七八九十百〇零\d、]+'
TOPIC = re.compile(r'(?:专题\s*(?:' + NUM + r')?|第\s*' + NUM + r'\s*[章节])[\s：:、.．\-—]*(.*)$')
TYPE = re.compile(r'^(?:【|\[)?(?:题型|考法|类型|考点)\s*(?:' + NUM + r')?[\s：:、.．\-—】\]]+(.+)$')
OUTLINE = re.compile(r'^(?:heading|标题)\s*([1-9])$', re.I)
TOC = re.compile(r'^(?:toc|目录)', re.I)
THEORY = re.compile(r'^(?:知识点|基础知识|知识梳理|知识回顾|知识清单|实验基础|参考答案|答案与解析)')
GENERIC = re.compile(r'^(?:(?:典型|课堂|精选|课后|配套|经典)?(?:例题|练习题?|习题|作业)|目录|答案|解析|分析|解答|详解|单选题|多选题|选择题|填空题|实验题|解答题|计算题)$')
SECTION = {'题型', '题型分析', '题型分类', '题型归纳'}
SENTENCE = re.compile(r'[。？?；;\r\n]|^(?:[A-H][.．、]|[（(]\d+[)）]|如图|已知|下列|某[个同物小]|求[：:]|【?(?:答案|解析|分析|详解|解答|批注)[】：:])')


def _plain(text):
    return re.sub(r'\s+', ' ', text).strip(' \t【】[]：:●•\uf06c')


def _title(text):
    if len(text) > 90 or SENTENCE.search(text):
        return ''
    text = _plain(text)
    if not text or THEORY.match(text) or GENERIC.fullmatch(text) or text in SECTION:
        return ''
    return text


def _topic(rows, filename):
    """The cover text box often appears in both DrawingML and the VML fallback."""
    stem = re.sub(r'[（(](?:含)?(?:参考)?答案[）)]$', '', filename)
    match = TOPIC.search(stem)
    inferred = _title(match[1]) if match else ''
    after_banner = False
    for p, pos, level, title_style in rows:
        if pos['paragraph'] > 40 or pos.get('source') or pos.get('stop'):
            break
        visible = lecture.visible_text(p).strip()
        if _plain(visible) == '目录':
            break
        boxes = dict.fromkeys(''.join(t.text or '' for t in box.iter(W + 't')).strip()
                              for box in p.iter(W + 'txbxContent'))
        for raw in (*boxes, visible):
            name = _title(raw)
            if not name:
                continue
            if raw in boxes and after_banner:
                return name, inferred
            found = TOPIC.search(name)
            if found and (raw in boxes or title_style or level == 1 or name.startswith('专题')):
                subject = _title(found[1])
                if subject:
                    return subject, inferred
            if raw in boxes and re.search(r'专题|讲义|复习|第.+章', name):
                after_banner = True
            elif title_style or (level == 1 and name == (inferred or stem)):
                return name, inferred
    return '', inferred


def _level(node, styles):
    props = node.find(W + 'pPr')
    level = lecture.value(props, 'outlineLvl')
    style_id = lecture.value(props, 'pStyle', '')
    seen = set()
    while style_id and style_id not in seen and len(seen) < 16:
        seen.add(style_id)
        style = styles.get(style_id)
        name = lecture.value(style, 'name', style_id)
        if TOC.match(name) or TOC.match(style_id):
            return 0, False
        if name.casefold() in ('title', '标题'):
            return None, True
        if level is None:
            level = lecture.value(style.find(W + 'pPr'), 'outlineLvl') if style is not None else None
            hit = OUTLINE.fullmatch(name) or OUTLINE.fullmatch(style_id)
            if level is None and hit:
                level = str(int(hit[1]) - 1)
        style_id = lecture.value(style, 'basedOn')
    return (int(level) + 1 if level and re.fullmatch('[0-8]', level) else None), False


def extract_headings(path):
    file = Path(path)
    if (file.suffix.lower() != '.docx' or file.is_symlink() or file.name.startswith('~$')
            or not 0 < file.stat().st_size <= 128 * 1024**2):
        raise ValueError('请选择有效的 Word 讲义正文。')
    with zipfile.ZipFile(file) as archive:
        body = lecture.read_xml(archive, 'word/document.xml').find(W + 'body')
        styles = lecture.read_xml(archive, 'word/styles.xml', True)
        lists = lecture.Numbering(lecture.read_xml(archive, 'word/numbering.xml', True), styles)
    positions = {}
    parsed = lecture.scan_lecture(body, lists, positions)
    if len(parsed['questions']) > 500:
        raise ValueError('单份讲义超过 500 题。')
    questions = {q['lecture_source']['paragraph']: q for q in parsed['questions']}
    style_map = lecture.styles_of(styles)[0]
    rows = []
    for p, table_row, *_ in lecture.word_paragraphs(body):
        pos = positions.get(p)
        if not pos or pos.get('stop'):
            break
        if table_row is not None and not pos.get('source'):
            continue
        level, title_style = _level(p, style_map)
        if level != 0 or pos.get('source'):
            rows.append((p, pos, level, title_style))
    cover, inferred = _topic(rows, file.stem)
    warnings = list(parsed['warnings'])
    if cover and inferred and cover != inferred:
        warnings.append(f'封面专题“{cover}”与文件名“{inferred}”不同，按封面提取，请核对。')
    topic = cover or inferred or _title(file.stem)
    if not cover and not inferred:
        warnings.append('未识别明确专题，暂按文件名归类，请核对。')
    groups, outline, previous = [], {}, {}
    theory_level = None
    for p, pos, level, title_style in rows:
        ordinal = pos['paragraph']
        if pos.get('source'):
            q = questions.get(ordinal)
            if not q:
                continue
            kind, number = q['kind'], q['number']
            group, last = previous.get(kind, (1, 0))
            group += int(number <= last)
            previous[kind] = group, number
            headings = [] if theory_level else list(dict.fromkeys(outline.values()))
            item = dict(label=('例' if kind == 'example' else 'T') + str(number),
                        group=group, paragraph=ordinal, stem=' '.join(q['stem'].split())[:100])
            # Classify before the 100-character heading preview cuts off later stages.
            mix = combos.classify(q['stem'])
            if mix:
                item['combination'] = mix
            if combos.named(headings):
                item['combination_excerpt'] = q['stem'][:500]
            if not groups or headings != groups[-1]['headings']:
                groups.append(dict(headings=headings, items=[]))
            groups[-1]['items'].append(item)
            continue
        if pos.get('option') or pos.get('boundary') or title_style:
            continue
        text = lecture.visible_text(p).strip()
        if not text or '\t' in text or lecture.ANSWER.search(text):
            continue
        # Never promote arbitrary short paragraphs or numbered prose.
        marker = TYPE.fullmatch(text)
        if not level and not marker:
            continue
        label = _plain(marker[1] if marker else re.sub(r'^' + NUM + r'[、.．]\s*', '', text))
        level = level or 2
        if SENTENCE.search(text) or len(text) > 90 or GENERIC.fullmatch(label):
            continue
        outline = {k: v for k, v in outline.items() if k < level}
        if theory_level and level <= theory_level:
            theory_level = None
        if THEORY.match(label):
            theory_level = theory_level or level
        elif not theory_level and _title(label) and label != topic and not TOPIC.search(label):
            outline[level] = label
    unlabeled = sum(len(group['items']) for group in groups if not group['headings'])
    if unlabeled:
        warnings.append(f'{unlabeled} 道题没有可靠的题型小标题，请结合题干核对。')
    return dict(topic=topic, groups=groups, warnings=warnings)
