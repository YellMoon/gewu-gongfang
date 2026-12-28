"""Small, deterministic OOXML lists. No Office installation or private data."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import zipfile
from xml.sax.saxutils import escape

PARSERS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PARSERS))

from parse_study_lecture import parse_lecture

NS = ('xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
      'xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"')


def level(index, label, start=1, fmt='decimal', extra=''):
    return (f'<w:lvl w:ilvl="{index}"><w:numFmt w:val="{fmt}"/><w:start w:val="{start}"/>'
            f'<w:lvlText w:val="{label}"/>{extra}</w:lvl>')


def abstract(aid, levels, attrs=''):
    return f'<w:abstractNum w:abstractNumId="{aid}" {attrs}>{levels}</w:abstractNum>'


def num(nid, aid, override=''):
    return f'<w:num w:numId="{nid}"><w:abstractNumId w:val="{aid}"/>{override}</w:num>'


def props(nid=None, index=None, style=None, extra=''):
    item = f'<w:pStyle w:val="{style}"/>' if style is not None else ''
    if nid is not None or index is not None:
        item += '<w:numPr>'
        if index is not None:
            item += f'<w:ilvl w:val="{index}"/>'
        if nid is not None:
            item += f'<w:numId w:val="{nid}"/>'
        item += '</w:numPr>'
    return f'<w:pPr>{item}{extra}</w:pPr>'


def p(text, nid=None, index=None, style=None, extra=''):
    return (f'<w:p>{props(nid, index, style, extra)}'
            f'<w:r><w:t>{escape(text)}</w:t></w:r></w:p>')


BASE = (abstract(1, level(0, '例%1．')) + abstract(2, level(0, '%1.'))
        + num(10, 1) + num(20, 2))


class StudyLectureTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / '中文 讲义.docx'

    def doc(self, body, numbering=BASE, styles=''):
        with zipfile.ZipFile(self.path, 'w') as archive:
            archive.writestr('word/document.xml', f'<w:document {NS}><w:body>{body}</w:body></w:document>')
            archive.writestr('word/styles.xml', f'<w:styles {NS}>{styles}</w:styles>')
            if numbering:
                archive.writestr('word/numbering.xml', f'<w:numbering {NS}>{numbering}</w:numbering>')
        return parse_lecture(self.path)

    def test_independent_counters_packed_options_subquestions_and_answers(self):
        body = (p('已知电流为 2 A. 求电压。', 10) + p('电阻恒定。') + p('A. 1 V    B． 2 V')
                + p('C、3 V') + p('D．4 V') + p('【解析】不要附加')
                + p('滑块沿斜面运动', 20) + p('（1）求加速度') + p('子问补充')
                + p('（2025）小车运动', 10) + p('参考答案') + p('答案表不能当题干', 20))
        result = self.doc(body)
        self.assertFalse(result['warnings'])
        records = result['questions']
        self.assertEqual([q['lecture_source']['paragraph'] for q in records], [1, 7, 10])
        for q in records:
            self.assertEqual(q['lecture_source']['number'], q['number'])
            self.assertEqual(q['lecture_source']['kind'], q['kind'])
            self.assertRegex(q['lecture_source']['hash'], r'^[a-f0-9]{64}$')
        self.assertEqual([{k: v for k, v in q.items() if k != 'lecture_source'} for q in records], [
            {'kind': 'example', 'number': 1, 'stem': '已知电流为 2 A. 求电压。\n电阻恒定。',
             'options': ['1 V', '2 V', '3 V', '4 V']},
            {'kind': 'exercise', 'number': 1, 'stem': '滑块沿斜面运动', 'options': []},
            {'kind': 'example', 'number': 2, 'stem': '（2025）小车运动', 'options': []},
        ])

    def test_body_marker_section_and_conflict(self):
        result = self.doc(p('例：小车', 20) + p('【例题】滑块', 20) + p('例3. 小球', 20)
                          + p('例如在地面上', 20) + p('例题精讲') + p('另一个例题', 20)
                          + p('课堂练习') + p('练习题：甲', 20) + p('例8. 冲突', 20))
        self.assertEqual([(q['kind'], q['number'], q['stem']) for q in result['questions']], [
            ('example', 1, '小车'), ('example', 2, '滑块'), ('example', 3, '小球'),
            ('exercise', 4, '例如在地面上'), ('example', 5, '另一个例题'), ('exercise', 6, '甲'),
        ])
        self.assertIn('冲突', result['warnings'][0])

    def test_body_marker_before_illustration_and_implicit_level(self):
        result = self.doc(p('例题如图所示', 20) + p('【例】求卸载后的速度', 20)
                          + p('例如甲、乙两车', 20))
        self.assertEqual([(q['kind'], q['stem']) for q in result['questions']], [
            ('example', '如图所示'), ('example', '求卸载后的速度'), ('exercise', '例如甲、乙两车'),
        ])

    def test_instance_restart_and_level_overrides(self):
        numbers = BASE + num(21, 2, '<w:lvlOverride w:ilvl="0"><w:startOverride w:val="3"/>'
                            + level(0, '【例题%1】', 2) + '</w:lvlOverride>') + num(22, 2)
        result = self.doc(p('甲', 20) + p('乙', 21) + p('丙', 20) + p('丁', 22), numbers)
        self.assertEqual([(q['kind'], q['number']) for q in result['questions']], [
            ('exercise', 1), ('example', 3), ('exercise', 2), ('exercise', 1),
        ])
        self.assertIn('重复', result['warnings'][0])

    def test_style_inheritance_num_style_link_and_explicit_cancellation(self):
        numbers = (abstract(1, level(0, '%1.') + level(1, '例%2', start=5, extra='<w:pStyle w:val="Topic"/>'))
                   + abstract(2, '<w:numStyleLink w:val="ListStyle"/>') + num(10, 1) + num(20, 2))
        styles = (f'<w:style w:styleId="ListStyle" w:type="numbering">{props(10)}</w:style>'
                  f'<w:style w:styleId="Topic" w:type="paragraph">{props(20, 0)}</w:style>'
                  '<w:style w:styleId="Child" w:type="paragraph"><w:basedOn w:val="Topic"/></w:style>')
        result = self.doc(p('甲', style='Child') + p('补充', nid=0, style='Child')
                          + p('乙', index=1, style='Child') + p('丙', nid=10, index=0, style='Child'),
                          numbers, styles)
        self.assertEqual([(q['kind'], q['number'], q['stem']) for q in result['questions']], [
            ('example', 5, '甲\n补充'), ('example', 6, '乙'), ('exercise', 1, '丙'),
        ])

    def test_multilevel_restart_and_never_restart(self):
        for restart, last in ((1, 1), (0, 3)):
            with self.subTest(restart=restart):
                numbers = abstract(1, level(0, '第%1章') + level(1, '例%2', extra=f'<w:lvlRestart w:val="{restart}"/>')) + num(1, 1)
                body = p('第一章', 1) + p('甲', 1, 1) + p('乙', 1, 1) + p('第二章', 1) + p('丙', 1, 1)
                self.assertEqual([q['number'] for q in self.doc(body, numbers)['questions']], [1, 2, last])

    def test_non_question_numbering_tables_deleted_text_and_section_break(self):
        numbers = (abstract(1, level(0, '例%1'), 'w15:restartNumberingAfterBreak="1"')
                   + abstract(2, level(0, '%1.', fmt='upperLetter'))
                   + abstract(3, level(0, '•', fmt='bullet')) + num(1, 1) + num(2, 2) + num(3, 3))
        body = (p('知识点', 3) + p('题目', 1) + '<w:del>' + p('已删除', 1) + '</w:del>'
                + '<w:tbl><w:tr><w:tc>' + p('选项甲', 2) + p('选项乙', 2) + '</w:tc></w:tr></w:tbl>'
                + p('', extra='<w:sectPr/>') + p('另一个题目', 1))
        result = self.doc(body, numbers)
        self.assertEqual([q['number'] for q in result['questions']], [1, 1])
        self.assertEqual(result['questions'][0]['options'], ['选项甲', '选项乙'])
        self.assertIn('重复', result['warnings'][0])

    def test_skip_unreliable_numbering_and_preserve_numbered_empty_slot(self):
        result = self.doc(p('', 10) + p('乙', 10) + p('缺少定义', 999) + p('丙', 10))
        self.assertEqual([q['number'] for q in result['questions']], [2, 3])
        self.assertTrue(result['warnings'])
        self.assertEqual(self.doc(p('第 1 题'), numbering='')['questions'], [])

    def test_experiment_substeps_symbols_and_numbered_choices(self):
        symbol = ('<w:p><w:r><w:rPr><w:rFonts w:ascii="Symbol"/></w:rPr>'
                  '<w:t>m</w:t></w:r></w:p>')
        result = self.doc(p('实验步骤如下', 20) + p('A. 安装器材') + p('B. 整理器材')
                          + p('实验结果为（    ）', 20) + p('A. 甲 B. 乙')
                          + p('动摩擦因数为', 20) + symbol + p('速度变化为 −1 m/s'))
        self.assertEqual(result['questions'][0]['stem'], '实验步骤如下\nA. 安装器材\nB. 整理器材')
        self.assertEqual(result['questions'][1]['options'], ['甲', '乙'])
        self.assertEqual(result['questions'][2]['stem'], '动摩擦因数为\nμ\n速度变化为 -1 m/s')

    def test_cli_utf8_no_side_effects_and_invalid_file(self):
        expected = self.doc(p('题干 A.甲 B.乙 C.丙 D.丁', 20))
        self.assertEqual(expected['questions'][0]['options'], ['甲', '乙', '丙', '丁'])
        before = self.path.read_bytes()
        command = [sys.executable, '-B', str(PARSERS / 'parse_study_lecture.py'), str(self.path)]
        result = subprocess.run(command, capture_output=True, check=True)
        self.assertEqual(json.loads(result.stdout.decode('utf-8')), expected)
        self.assertFalse(result.stderr)
        self.assertEqual(self.path.read_bytes(), before)
        self.assertEqual(list(self.path.parent.iterdir()), [self.path])
        self.path.write_bytes(b'bad docx')
        invalid = json.loads(subprocess.check_output(command).decode('utf-8'))
        self.assertFalse(invalid['questions'])
        self.assertTrue(invalid['warnings'])
        self.assertEqual(invalid['error'], 'invalid_docx')
        self.doc(p('练习题参考答案') + p('不应导入', 20))
        answer_key = json.loads(subprocess.check_output(command).decode('utf-8'))
        self.assertFalse(answer_key['questions'])
        self.assertNotIn('error', answer_key)


if __name__ == '__main__':
    unittest.main()
