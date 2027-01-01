"""Synthetic lectures, with the same automatic list styles as the existing importer."""
from pathlib import Path
import sys
import tempfile
import unittest
import zipfile

from study_lecture_headings import extract_headings

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'modules/question-bank/parsers/tests'))
from test_parse_study_lecture import BASE, NS, num, p


def box(value):
    item = f'<w:txbxContent>{p(value)}</w:txbxContent>'
    return f'<w:p><w:r><w:drawing>{item}</w:drawing><w:pict>{item}</w:pict></w:r></w:p>'


class LectureOutlineTest(unittest.TestCase):
    def sample(self, *parts, name='高三讲义-专题08-动量.docx'):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / name
            styles = ('<w:style w:type="paragraph" w:styleId="h2"><w:name w:val="heading 2"/></w:style>'
                      '<w:style w:type="paragraph" w:styleId="h3"><w:name w:val="标题 3"/></w:style>'
                      '<w:style w:type="paragraph" w:styleId="sub"><w:basedOn w:val="h3"/></w:style>')
            with zipfile.ZipFile(path, 'w') as archive:
                archive.writestr('word/document.xml', f'<w:document {NS}><w:body>{"".join(parts)}</w:body></w:document>')
                archive.writestr('word/styles.xml', f'<w:styles {NS}>{styles}</w:styles>')
                archive.writestr('word/numbering.xml', f'<w:numbering {NS}>{BASE}{num(30, 1)}</w:numbering>')
                archive.writestr('word/comments.xml', f'<w:comments {NS}>{p("题型三：假解析",style="h2")}</w:comments>')
            return extract_headings(path)

    def test_nested_outline_caption_distinct_numbers_and_toc(self):
        result = self.sample(
            box('高中物理选考复习——专题08'), box('动量'), p('目录'), p('例题\t2', style='TOC2'),
            p('知识点', style='h2'), p('动量和冲量', style='h3'), p('1．概念及比较'),
            p('类碰撞', style='h2'), p('板块模型', style='sub'), p('向右运动的木板。', 10),
            p('A．速度不变'), p('B．速度变大'), p('某同学推动木块。', 20),
            p('弹簧模型', style='h3'), p('光滑面上的小球。', 30),
            p('人船模型', extra='<w:outlineLvl w:val="1"/>'), p('小船静止。', 20),
            p('参考答案'), p('试卷分析', style='h2'), p('禁止读取尾部', 10))
        self.assertEqual(result['topic'], '动量')
        self.assertEqual([g['headings'] for g in result['groups']],
                         [['类碰撞', '板块模型'], ['类碰撞', '弹簧模型'], ['人船模型']])
        items = [q for g in result['groups'] for q in g['items']]
        self.assertEqual([(q['label'], q['group'], q['paragraph']) for q in items],
                         [('例1', 1, 10), ('T1', 1, 13), ('例1', 2, 15), ('T2', 1, 17)])
        self.assertNotIn('A．', items[0]['stem'])

    def test_knowledge_is_not_a_question_type_and_unknown_is_unlabeled(self):
        result = self.sample(p('基础知识', style='h2'), p('知识点归纳', style='h3'),
                             p('未找到题型。', 10), p('题型', style='h2'), p('反冲运动', style='h3'),
                             p('已知小球速度。', 10), p('A．伪标题', style='h3'),
                             p('【解析】题型一：另一个标题', style='h3'),
                             p('速度变化。', 20), p('题型三：连接体'), p('运动方向。', 20))
        self.assertEqual(result['topic'], '动量')
        self.assertEqual([g['headings'] for g in result['groups']], [[], ['反冲运动'], ['连接体']])
        self.assertEqual(len(result['groups'][1]['items']), 2)

    def test_mismatch_warns_without_replacing_cover(self):
        result = self.sample(box('高中物理复习——专题03'), box('动力学专题'), p('传送带', style='h2'),
                             p('题干' * 80, 10), name='2026届讲义-专题03-力与运动.docx')
        self.assertEqual(result['topic'], '动力学专题')
        self.assertIn('力与运动', result['warnings'][0])
        self.assertEqual(len(result['groups'][0]['items'][0]['stem']), 100)

    def test_no_numbered_items(self):
        result = self.sample(p('目录'), p('例题\t5', style='TOC2'), p('答案'))
        self.assertEqual(result['groups'], [])
        self.assertTrue(result['warnings'])

    def test_toc_cannot_supply_a_type_when_the_heading_is_missing(self):
        result = self.sample(p('题型一：目录条目', style='TOC2'), p('待判断的题干。', 10))
        self.assertEqual(result['groups'][0]['headings'], [])
        self.assertIn('小标题', result['warnings'][-1])


if __name__ == '__main__':
    unittest.main()
