"""Check lecture boundaries against real OOXML fragments, without Word."""
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_parse_study_lecture import BASE, NS, p, parse_lecture, props
from parse_word import (
    _collapse_token_tables, attach_referenced_assets_from_rich_rows,
    extract_numbered_items_from_xml, parse_lecture_numbered_items, read_docx_token_rich_blocks,
)

NAMESPACES = NS + (' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
                   ' xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'
                   ' xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"')
REL = ('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
       '<Relationship Id="img" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image"'
       ' Target="media/{}.png"/></Relationships>')
IMAGE = '<w:r><w:drawing><a:blip r:embed="img"/></w:drawing></w:r>'
MATH = '<m:oMath><m:r><m:t>x</m:t></m:r></m:oMath>'


def annotated(text, cid, nid=None):
    return p(text, nid).replace('</w:p>', (
        f'<w:commentRangeStart w:id="{cid}"/><w:commentRangeEnd w:id="{cid}"/>'
        f'<w:r><w:commentReference w:id="{cid}"/></w:r></w:p>'
    ))


def table(body):
    return f'<w:tbl><w:tr><w:tc>{body}</w:tc></w:tr></w:tbl>'


class LectureAlignmentTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / 'lecture.docx'

    def prepare(self, body, comments=None):
        with zipfile.ZipFile(self.path, 'w') as docx:
            docx.writestr('word/document.xml', f'<w:document {NAMESPACES}><w:body>{body}</w:body></w:document>')
            docx.writestr('word/numbering.xml', f'<w:numbering {NS}>{BASE}</w:numbering>')
            if comments:
                xml = ''.join(f'<w:comment w:id="{cid}">{value}</w:comment>' for cid, value in comments.items())
                docx.writestr('word/comments.xml', f'<w:comments {NAMESPACES}>{xml}</w:comments>')
            for name in ('document', 'comments'):
                docx.writestr(f'word/_rels/{name}.xml.rels', REL.format(name))
                docx.writestr(f'word/media/{name}.png', name.encode('ascii'))

    def rich(self):
        rows = read_docx_token_rich_blocks(self.path, collapse_tables=True)
        comments = read_docx_token_rich_blocks(self.path, 'word/comments.xml')
        questions = parse_lecture_numbered_items(extract_numbered_items_from_xml(self.path, rows, comments))
        attach_referenced_assets_from_rich_rows(questions, rows + comments)
        return questions

    def test_textbox_nested_table_and_content_control_cannot_shift_next_question(self):
        drawing = '<w:r><w:pict><w:txbxContent>' + p('Only a label', 10) + '</w:txbxContent></w:pict></w:r>'
        first = annotated('First', 1, 10)
        cell = p('Outer').replace('</w:p>', drawing + '</w:p>') + table(p('Nested')) + p('')
        second = '<w:sdt><w:sdtContent>' + annotated('Second', 2, 20) + '</w:sdtContent></w:sdt>'
        self.prepare(first + table(cell) + second, {2: p('Answer two'), 1: p('Answer one')})
        rich, plain = self.rich(), parse_lecture(self.path)['questions']
        self.assertEqual([q['lecture_source'] for q in rich], [q['lecture_source'] for q in plain])
        self.assertEqual([q['lecture_source']['paragraph'] for q in rich], [1, 5])
        self.assertEqual([q['answer'] for q in rich], ['Answer one', 'Answer two'])
        self.assertEqual(rich[1]['stem'], 'Second')
        self.assertIn('Nested', rich[0]['stem'])
        self.assertNotIn('Only a label', rich[0]['stem'])

    def test_reordered_rows_are_rejected_even_with_the_same_length(self):
        self.prepare(p('First', 20) + p('Second', 20))
        rows = read_docx_token_rich_blocks(self.path)
        with self.assertRaisesRegex(ValueError, 'position mismatch'):
            _collapse_token_tables(self.path, rows[::-1])
        rows[1]['source']['hash'] = rows[0]['source']['hash']
        with self.assertRaisesRegex(ValueError, 'misaligned'):
            extract_numbered_items_from_xml(self.path, rows, [])

    def test_blank_number_counted_but_image_formula_only_items_preserved(self):
        self.prepare(p('First', 20) + p(' ', 20)
                     + f'<w:p>{props(20)}{IMAGE}</w:p><w:p>{props(20)}{MATH}</w:p>'
                     + p('Last', 20) + p('练习题参考答案') + p('Stop', 20))
        qs = self.rich()
        self.assertEqual([q['lecture_source']['number'] for q in qs], [1, 3, 4, 5])
        self.assertEqual([q['index'] for q in qs], list(range(4)))
        self.assertTrue(qs[1]['has_image'])
        self.assertTrue(qs[2]['has_formula'])
        self.assertEqual([q['number'] for q in parse_lecture(self.path)['questions']], [1, 5])

    def test_manual_diagram_with_labelled_answers_is_a_question_without_video_number(self):
        self.prepare(
            annotated('3．若图中各装置处于静止状态，求各气体的压强．', 1)
            + f'<w:p>{IMAGE}</w:p>' + annotated('Next', 2, 20),
            {1: p('甲：大气压') + p('乙：两倍大气压'), 2: p('其他答案')},
        )
        first, _ = self.rich()
        self.assertNotIn('lecture_needs_review', first)
        self.assertEqual(first['lecture_source']['kind'], 'unindexed')
        self.assertIsNone(first['lecture_source']['number'])

    def test_independent_unindexed_items_retain_own_answers_and_diagrams_only(self):
        self.prepare(
            annotated('1．等压过程的定义及特点', 1)
            + annotated('图中各液柱的压强分别是多少？', 2)
            + p('随后的知识点') + p('2．压强的计算方法。')
            + annotated('3．若已知液体密度，求气体压强。', 3)
            + f'<w:p>{IMAGE}</w:p>' + p('补充说明') + annotated('Next', 4, 20),
            {1: p('备注'), 2: p('答案一'), 3: p('答案二'), 4: p('答案三')},
        )
        unnumbered, manual, numbered = self.rich()
        self.assertNotIn('lecture_needs_review', unnumbered)
        self.assertTrue(manual['lecture_needs_review'])
        self.assertEqual(unnumbered['stem'], '图中各液柱的压强分别是多少？')
        self.assertIn('<img', manual['stem'])
        self.assertNotIn('说明', manual['stem'])
        self.assertFalse(manual['stem'].startswith('3'))
        for question in (manual, unnumbered):
            self.assertEqual(question['lecture_source']['kind'], 'unindexed')
            self.assertIsNone(question['lecture_source']['number'])
        self.assertEqual(numbered['lecture_source']['number'], 1)
        self.assertEqual([q['answer'] for q in (unnumbered, manual, numbered)], ['答案一', '答案二', '答案三'])

    def test_multiline_anchor_uses_start_and_does_not_duplicate_across_questions(self):
        first = p('First', 20).replace('</w:p>', '<w:commentRangeStart w:id="1"/></w:p>')
        second = annotated('Second', 2, 20).replace('</w:p>',
            '<w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r></w:p>')
        self.prepare(first + second, {1: p('Correct'), 2: p('Other')})
        self.assertEqual([q['answer'] for q in self.rich()], ['Correct', 'Other'])

    def test_independent_subquestion_comments_stay_in_one_labelled_answer(self):
        self.prepare(p('说明', 10) + annotated('（1）甲', 7) + annotated('(2)乙', 8)
                     + annotated('（3）丙', 9), {7: p('D'), 9: p('E'), 8: p('B')})
        q = self.rich()[0]
        self.assertEqual(q['answer'], '(1) D\n(2) B\n(3) E')
        self.assertTrue(all(not sub['answer'] for sub in q['sub_questions']))

    def test_table_comment_has_its_own_image_and_formula_not_the_body_asset(self):
        self.prepare(p('First', 10) + table(annotated('Cell', 5)) + p('Second', 20),
                     {5: f'<w:p>{MATH}{IMAGE}</w:p>'})
        first, second = self.rich()
        self.assertEqual(first['formulas'][0]['source']['comment_id'], '5')
        self.assertEqual([a['source_part'] for a in first['assets']], ['word/media/comments.png'])
        self.assertIn('<img', first['answer'])
        self.assertFalse(second['answer'])
        self.assertFalse(second['assets'])
        self.assertFalse(second['formulas'])


if __name__ == '__main__':
    unittest.main()
