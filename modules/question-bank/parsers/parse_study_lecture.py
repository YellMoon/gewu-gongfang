#!/usr/bin/env python3
"""Read a .docx lecture as plain text for conservative question/video matching.

Only Word's main text, styles and numbering are needed. No Word automation,
media extraction, imports from the rich parser or filesystem writes.
"""
import json
import os
import re
import sys
import unicodedata
import zipfile
from collections import Counter, defaultdict
from xml.etree import ElementTree as ET


W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
W15 = '{http://schemas.microsoft.com/office/word/2012/wordml}'
SKIP = {W + tag for tag in ('del', 'moveFrom', 'drawing', 'object', 'pict', 'txbxContent')}
# The desktop runtime runs this script in isolated mode.
if os.path.dirname(os.path.abspath(__file__)) not in sys.path:
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from word_symbols import explicit_symbol, run_text
from word_content import paragraph_digest, word_paragraphs
DECIMAL = {'decimal', 'decimalZero', 'decimalFullWidth', 'decimalHalfWidth'}
OPTION = re.compile(r'(?<![a-zA-Z])([A-G])[.．、]\s*', re.I)
SUBQUESTION = re.compile(r'^\s*(?:[(（]\s*\d+\s*[)）]|[①-⑩])')
ANSWER = re.compile(r'【(?:参考答案|答案|解析|详解|解答)】|(?:^|\s)(?:答案|解析|详解|解答)\s*[:：]')
TYPE = re.compile(r'^(?:[一二三四五六七八九十\d]+[、.])?(?:单选|多选|选择|非选择|填空|实验|解答|计算|综合)题(?:\(.*?\))?[:：]?$')
TOPIC = re.compile(r'^(?:(?:实验|解答题)?专题\d+|[一二三四五六七八九十]+[、.．])')
# Body markers are separate from the Word list label. Avoid matching 例如/例子.
PREFIX = re.compile(r'^\s*[【\[（(]?\s*(例题|例(?!如|子|外|中|证|句|示|举)|练习题?)'
                    r'\s*(\d{1,5}(?!\d|[.．]\d))?\s*[】\]）)]?\s*[.:：．、]?\s*')
LABEL = re.compile(r'[【\[(]?(例题?|练习题?)?%([1-9])[】\])]?[.:、]?')
SECTION = {
    'example': re.compile(r'(?:典型|经典|课堂|精选|知识点)?例题(?:精讲|讲解|分析|示范)?'),
    'exercise': re.compile(r'(?:课后|随堂|同步|基础|课堂|巩固|配套)?(?:练习题?|作业|习题)'),
}


def read_xml(archive, name, optional=False):
    if optional and name not in archive.NameToInfo:
        return ET.Element('empty')
    info = archive.getinfo(name)
    if info.file_size > 32 * 1024 * 1024:
        raise ValueError('XML part too large')
    data = archive.read(info)
    if b'<!DOCTYPE' in data or b'<!ENTITY' in data:
        raise ValueError('Unexpected DTD')
    return ET.fromstring(data)


def value(parent, tag, default=None):
    node = parent.find(W + tag) if parent is not None else None
    return node.get(W + 'val', default) if node is not None else default


def styles_of(styles):
    records = {s.get(W + 'styleId'): s for s in styles.findall(W + 'style')}
    default = next((sid for sid, node in records.items()
                    if node.get(W + 'type') == 'paragraph' and node.get(W + 'default') in ('1', 'true')), '')
    return records, default


def num_properties(props):
    num = props.find(W + 'numPr') if props is not None else None
    return value(num, 'numId'), value(num, 'ilvl')


class Numbering:
    """Resolve the effective list level, keeping counters per list instance."""

    def __init__(self, root, styles):
        self.styles, self.default = styles_of(styles)
        self.nums = {n.get(W + 'numId'): n for n in root.findall(W + 'num')}
        self.abstracts = {a.get(W + 'abstractNumId'): a for a in root.findall(W + 'abstractNum')}
        self.levels = {}
        self.break_restart = set()
        self.counts = defaultdict(dict)
        self.links = defaultdict(set)
        for nid in self.nums:
            for index, level in self.resolve(nid, set()).items():
                if level.get('pStyle'):
                    self.links[level['pStyle']].add((nid, index))

    def style_chain(self, sid):
        seen = set()
        while sid in self.styles and sid not in seen:
            seen.add(sid)
            style = self.styles[sid]
            yield style
            sid = value(style, 'basedOn')

    @staticmethod
    def level_values(level):
        if level is None:
            return {}
        return {tag: val for tag in ('numFmt', 'lvlText', 'start', 'lvlRestart', 'pStyle')
                if (val := value(level, tag)) is not None}

    def resolve(self, nid, seen):
        if nid in self.levels:
            return self.levels[nid]
        if nid in seen or nid not in self.nums:
            return {}
        seen.add(nid)
        num = self.nums[nid]
        abstract = self.abstracts.get(value(num, 'abstractNumId'))
        if abstract is None:
            return {}
        levels = {}
        # Some templates indirect through a numbering style.
        for style in self.style_chain(value(abstract, 'numStyleLink')):
            linked, _ = num_properties(style.find(W + 'pPr'))
            if linked:
                levels = {i: dict(lvl) for i, lvl in self.resolve(linked, seen).items()}
                if linked in self.break_restart:
                    self.break_restart.add(nid)
                break
        if abstract.get(W15 + 'restartNumberingAfterBreak') in ('1', 'true', 'on'):
            self.break_restart.add(nid)
        for lvl in abstract.findall(W + 'lvl'):
            levels.setdefault(int(lvl.get(W + 'ilvl', '0')), {}).update(self.level_values(lvl))
        for override in num.findall(W + 'lvlOverride'):
            level = levels.setdefault(int(override.get(W + 'ilvl', '0')), {})
            level.update(self.level_values(override.find(W + 'lvl')))
            start = value(override, 'startOverride')
            if start is not None:
                level['start'] = start
        self.levels[nid] = levels
        return levels

    def paragraph(self, paragraph):
        props = paragraph.find(W + 'pPr')
        sid = value(props, 'pStyle', self.default)
        chain = list(self.style_chain(sid))
        names = [sid] + [value(s, 'name', '') for s in chain]
        heading = any(re.search(r'heading|title|标题', name, re.I) for name in names)
        nid, ilvl = num_properties(props)
        links = set()
        style_level = None
        for style in chain:
            inherited_id, inherited_level = num_properties(style.find(W + 'pPr'))
            if nid is None:
                nid = inherited_id
            if style_level is None and (inherited_id is None or inherited_id == nid):
                style_level = inherited_level
            if not links:
                links = self.links.get(style.get(W + 'styleId'), set())
        if nid is None and len(links) == 1:
            nid, linked_level = next(iter(links))
            if ilvl is None:
                ilvl = linked_level
        if nid is None or nid == '0':
            return heading, None
        if ilvl is None:
            ilvl = next((level for num, level in links if nid == num), style_level or 0)
        index = int(ilvl)
        levels = self.levels.get(nid, {})
        level = levels.get(index, {})
        counts = self.counts[nid]
        for other in list(counts):
            # lvlRestart is one-based. 0 explicitly suppresses restarting.
            restart = int(levels.get(other, {}).get('lvlRestart', other))
            if other > index and index < restart <= other:
                del counts[other]
        counts[index] = counts.get(index, int(level.get('start', 1)) - 1) + 1
        return heading, (index, counts[index], level)

    def end_section(self):
        for nid in self.break_restart:
            self.counts.pop(nid, None)


def paragraphs(node):
    if node.tag == W + 'p':
        yield node
    else:
        for paragraph, *_ in word_paragraphs(node):
            yield paragraph


def visible_text(node):
    if node.tag in SKIP or node.tag.endswith('}Fallback'):
        return ''
    if node.tag == W + 't':
        return (node.text or '').replace('−', '-')
    if node.tag == W + 'sym':
        return explicit_symbol(node)
    if node.tag in (W + 'br', W + 'cr'):
        return '\n'
    if node.tag == W + 'tab':
        return '\t'
    if node.tag == W + 'r':
        fonts = node.find(f'{W}rPr/{W}rFonts')
        return ''.join(run_text(visible_text(child), fonts) if child.tag == W + 't'
                       else visible_text(child) for child in node)
    return ''.join(visible_text(child) for child in node)


def compact(text):
    return re.sub(r'\s+', '', unicodedata.normalize('NFKC', text))


def kind_of(marker):
    return 'example' if marker.startswith('例') else 'exercise'


def split_stem(lines):
    """Like parse_word: separate option labels, packed choices and subquestions."""
    for i, line in enumerate(lines):
        if i and SUBQUESTION.match(line):
            lines = lines[:i]
            break
    # Prefer A at a paragraph boundary. A unit, point or chemical symbol in
    # the stem must not win over the actual choices in following paragraphs.
    first = next((i for i, line in enumerate(lines) if i and
                  (marker := OPTION.match(line)) and marker[1].upper() == 'A'), None)
    if first is None:
        for i, line in enumerate(lines):
            markers = list(OPTION.finditer(line))
            following = OPTION.match(lines[i + 1]) if i + 1 < len(lines) else None
            if following:
                markers.append(following)
            for left, right in zip(markers, markers[1:]):
                if left[1].upper() == 'A' and right[1].upper() == 'B' and left.start():
                    first = i + 1
                    lines = lines[:i] + [line[:left.start()].strip(), line[left.start():]] + lines[i + 1:]
                    break
            if first is not None:
                break
    if first is None:
        return '\n'.join(lines).strip(), []
    stem = '\n'.join(lines[:first]).strip()
    # Mirror should_inline_option() for labelled experiment steps.
    if any(word in stem for word in ('实验', '解答', '综合')) and not re.search(r'[（(]\s{2,}[）)]', stem):
        return '\n'.join(lines).strip(), []
    options = []
    for line in lines[first:]:
        if not OPTION.match(line):
            continue
        start = None
        for marker in OPTION.finditer(line):
            expected = chr(65 + len(options) + int(start is not None))
            if marker[1].upper() != expected:
                continue
            if start is not None:
                options.append(line[start:marker.start()].strip())
            start = marker.end()
        if start is not None:
            options.append(line[start:].strip())
    return stem, options


def parse_lecture(path):
    with zipfile.ZipFile(path) as archive:
        doc = read_xml(archive, 'word/document.xml')
        lists = Numbering(read_xml(archive, 'word/numbering.xml', True),
                          read_xml(archive, 'word/styles.xml', True))
    return scan_lecture(doc.find(W + 'body'), lists)


def scan_lecture(body, lists, positions=None):
    """The rich and plain readers must agree on the same source paragraph.

    Positions are ephemeral, scoped to the Word document being imported.
    Numbering runs through empty items, even though they are not questions.
    """
    if body is None:
        raise ValueError('Word document body missing')
    questions, warnings = [], []
    current = section = None
    lines, reported = [], set()

    def warn(message):
        category = re.sub(r'^第 \d+ 段', '', message)
        if len(warnings) < 30 and category not in reported:
            reported.add(category)
            warnings.append(message)

    def finish():
        nonlocal current
        if current:
            stem, options = split_stem(lines)
            if stem:
                questions.append(dict(current, stem=stem, options=options))
            else:
                warn('存在没有可匹配文字的题目，已跳过，请检查图片或公式题。')
        current = None
        lines.clear()

    for ordinal, paragraph in enumerate(paragraphs(body), 1):
        heading, item = lists.paragraph(paragraph)
        if positions is not None:
            position = positions[paragraph] = {'paragraph': ordinal, 'heading': heading}
        if paragraph.find(f'{W}pPr/{W}sectPr') is not None:
            lists.end_section()
        text = visible_text(paragraph).strip()
        title = compact(text).strip('【】[]: ')
        if re.fullmatch(r'(?:《.*?》)?(?:例题|练习题?|习题)?(?:参考)?答案(?:及解析|与解析)?', title):
            if positions is not None:
                position['stop'] = True
            break
        section_name = re.sub(r'^[一二三四五六七八九十\d]+[、.]', '', title)
        group = next((kind for kind, pattern in SECTION.items() if pattern.fullmatch(section_name)), None)
        if group and (item is None or heading):
            if positions is not None:
                position['heading'] = True
            finish()
            section = group
            continue
        if TYPE.match(title) or TOPIC.match(title):
            if positions is not None:
                position['heading'] = True
            finish()
            if TOPIC.match(title) and not TYPE.match(title):
                section = None
            continue

        kind = None
        if item is not None:
            index, number, level = item
            fmt = level.get('numFmt', 'decimal')
            label = compact(level.get('lvlText', ''))
            marker = LABEL.fullmatch(label)
            prefix = PREFIX.match(text)
            if not level:
                if positions is not None:
                    position['boundary'] = True
                finish()
                warn(f'第 {ordinal} 段找不到自动编号定义，已跳过。')
                continue
            if fmt in DECIMAL and marker and int(marker[2]) == index + 1:
                explicit = kind_of(marker[1]) if marker[1] else None
                if explicit or prefix or (index == 0 and not label.startswith(('(', '[', '【'))):
                    kind = explicit or (kind_of(prefix[1]) if prefix else section or 'exercise')
                    if prefix:
                        if (explicit and explicit != kind_of(prefix[1])) or (prefix[2] and int(prefix[2]) != number):
                            if positions is not None:
                                position['boundary'] = True
                            finish()
                            warn(f'第 {ordinal} 段正文标记与自动编号冲突，已跳过。')
                            continue
                        text = text[prefix.end():].strip()
            elif fmt in ('upperLetter', 'lowerLetter') and 1 <= number <= 7 and current:
                if positions is not None:
                    position['option'] = chr(64 + number)
                text = chr(64 + number) + '. ' + text
            elif fmt in DECIMAL and index > 0:
                finish()
                continue
            elif fmt in DECIMAL and label.startswith(('(', '[', '【')):
                finish()
                continue
            elif fmt in DECIMAL and index == 0:
                if positions is not None:
                    position['boundary'] = True
                finish()
                warn(f'第 {ordinal} 段编号格式不明确，已跳过。')
                continue

        if heading and kind != 'example':
            finish()
            section = None
            continue
        if kind:
            finish()
            if number < 1:
                if positions is not None:
                    position['boundary'] = True
                warn(f'第 {ordinal} 段编号不是正整数，已跳过。')
                continue
            source = {'kind': kind, 'number': number, 'paragraph': ordinal,
                      'hash': paragraph_digest(paragraph)}
            if positions is not None:
                position['source'] = source
            current = {'kind': kind, 'number': number, 'lecture_source': source}
        if not current:
            continue
        answer = ANSWER.search(text)
        content = text[:answer.start()] if answer else text
        lines.extend(line.strip() for line in content.splitlines() if line.strip())
        if answer:
            finish()

    finish()
    for (kind, number), count in Counter((q['kind'], q['number']) for q in questions).items():
        if count > 1:
            label = '例题' if kind == 'example' else '练习题'
            warn(f'{label} {number} 重复出现 {count} 次，请核对编号重启或分组。')
    if not questions:
        warn('未找到可匹配的 Word 自动编号题目，请检查编号样式及题干文字。')
    return {'questions': questions, 'warnings': warnings}


def main():
    try:
        result = parse_lecture(sys.argv[1])
    except (IndexError, KeyError, ValueError, OSError, RuntimeError, ET.ParseError, zipfile.BadZipFile):
        result = {'error': 'invalid_docx', 'questions': [], 'warnings': ['无法读取讲义，请检查是否为完整、未加密的 .docx 文件。']}
    sys.stdout.buffer.write(json.dumps(result, ensure_ascii=False).encode('utf-8'))


if __name__ == '__main__':
    main()
