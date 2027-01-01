"""Generated, private-data-free Word inputs. Run with python scripts/study_solution_source.test.py."""
import base64
from pathlib import Path
import sys
import tempfile
import unittest
import zipfile

import study_solution_source as source

sys.path.insert(0, str(source.ROOT / 'modules/question-bank/parsers/tests'))
from test_parse_study_lecture import BASE, NS, p

NAMESPACES = (NS + ' xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"'
              ' xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'
              ' xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"'
              ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"')


class SolutionSources(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)

    def document(self, *lines, numbered=False, picture=False, name='资料.docx'):
        path = self.folder / name
        paragraphs = ''.join(line if line.startswith('<w:p>') else p(line) for line in lines)
        with zipfile.ZipFile(path, 'w') as archive:
            archive.writestr('word/document.xml', f'<w:document {NAMESPACES}><w:body>{paragraphs}</w:body></w:document>')
            if numbered:
                archive.writestr('word/numbering.xml', f'<w:numbering {NS}>{BASE}</w:numbering>')
            if picture:
                archive.writestr('word/_rels/document.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                                 '<Relationship Id="pic" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image"'
                                 ' Target="media/pic.png"/></Relationships>')
                archive.writestr('word/media/pic.png', base64.b64decode(
                    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=='))
        return path

    def test_match_same_content_different_number(self):
        stem = '物体做匀速直线运动时速度如何变化？'
        lecture = self.document(p(stem, 20, 0), 'A. 不变', 'B. 变大', numbered=True, name='专题.docx')
        exam = self.document('一、单选题', '12．' + stem, 'A. 不变', 'B. 变大',
                             '《测试卷》参考答案', '12．A', '【详解】速度保持不变。')
        self.assertEqual(source.classify_source(lecture), 'lecture')
        self.assertEqual(source.classify_source(exam), 'exam')
        self.assertIsNone(source.validate_source(exam, 'exam'))
        left, right = source.read_questions(lecture)[0], source.read_questions(exam)[0]
        self.assertEqual((left['number'], right['number']), (1, 12))
        self.assertEqual(left['stem'], right['stem'])
        self.assertEqual([v['content'] for v in left['options']], [v['content'] for v in right['options']])
        self.assertEqual((left['analysis'], right['answer'], right['analysis']), ('', 'A', '速度保持不变。'))

    def test_answer_order_not_used_for_alignment(self):
        path = self.document('1．第一题', '2．第二题', '参考答案',
                             '2．乙', '【解析】乙对应第二题', '1．甲', '【详解】甲对应第一题')
        questions = source.read_questions(path)
        self.assertEqual([(row['number'], row['analysis']) for row in questions],
                         [(1, '甲对应第一题'), (2, '乙对应第二题')])

    def test_missing_repeated_wrong_and_extra_numbers(self):
        for numbers in ((2,), (1, 1), (1, 3), (1, 2, 3)):
            with self.subTest(numbers=numbers):
                path = self.document('1．第一题', '2．第二题', '参考答案',
                                     *(f'{n}．A【解析】内容' for n in numbers))
                with self.assertRaisesRegex(ValueError, '题号'):
                    source.validate_source(path, 'exam')
        path = self.document('1．第一题', '3．第三题', '参考答案', '1．A', '【解析】内容')
        with self.assertRaisesRegex(ValueError, '题号'):
            source.validate_source(path, 'exam')

    def test_mislabeled_subanswer(self):
        path = self.document('1．题目', '(1) 求高度', '(2) 求速度', '参考答案',
                             '1．答', '(3) 额外答案', '【解析】推导')
        with self.assertRaisesRegex(ValueError, '小题'):
            source.validate_source(path, 'exam')

    def test_topic_excludes_combined_answers(self):
        path = self.document('一、单选题', '1. 第一题', '【答案】A', '【解析】理由甲',
                             '二、解答题', '共同材料', '2. 第二题', '3. 第三题',
                             '【答案】2．A 3．B', '【详解】', '2. 理由乙', '3. 理由丙')
        self.assertEqual(source.classify_source(path), 'topic')
        self.assertIsNone(source.validate_source(path, 'topic'))
        self.assertEqual([(q['number'], q['analysis']) for q in source.read_questions(path)], [(1, '理由甲')])

    def test_metadata_and_unclear_sources_remain_outside_supplements(self):
        for path in (
            self.document('1．甲', '参考答案', '1．A', '【知识点】能量', name='题集.docx'),
            self.document('参考答案', '1．A【详解】原因', name='试卷答案.docx'),
            self.document('1．丙', '【答案】B', '【详解】原因', name='复习讲义.docx'),
            self.document(p('甲', 10, 0), '1．乙', '参考答案', '1．A【详解】原因', numbered=True),
        ):
            with self.subTest(name=path.name):
                self.assertEqual(source.classify_source(path), 'lecture')
                with self.assertRaises(ValueError):
                    source.validate_source(path, 'exam')

    def test_topic_without_answer_and_unexpected_number(self):
        path = self.document('1．第一题', '【解析】只有解析')
        self.assertEqual(source.classify_source(path), 'topic')
        self.assertEqual(source.read_questions(path)[0]['analysis'], '只有解析')
        path = self.document('1．第一题', '【解析】推导', '3．跳号题目', '【解析】其他推导')
        with self.assertRaisesRegex(ValueError, '编号异常'):
            source.validate_source(path, 'topic')

    def test_invalid_source(self):
        path = self.folder / '损坏的资料.docx'
        path.write_bytes(b'')
        with self.assertRaises(ValueError):
            source.validate_source(path, 'exam')

    def test_formula_and_picture_in_topic(self):
        formula = '<w:p><m:oMath><m:r><m:t>x</m:t></m:r></m:oMath></w:p>'
        figure = ('<w:p><w:r><w:drawing><wp:inline><wp:extent cx="952500" cy="476250"/>'
                  '<wp:docPr id="1" name="diagram"/><a:blip r:embed="pic"/></wp:inline></w:drawing></w:r></w:p>')
        path = self.document('1．计算位移', '(1) 列式', '(2) 计算', '【答案】3', '【详解】如图所示', formula, figure, picture=True)
        original = path.read_bytes()
        row = source.read_questions(path)[0]
        self.assertEqual(row['sub_questions'][1]['content'], '计算')
        self.assertIn('data-latex', row['analysis'])
        self.assertIn('question-asset://', row['analysis'])
        self.assertNotIn('base64', repr(row))
        self.assertNotIn('assets', row)
        self.assertEqual(path.read_bytes(), original)


if __name__ == '__main__':
    unittest.main()
