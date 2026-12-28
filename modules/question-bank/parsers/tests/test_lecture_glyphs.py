import sys
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from parse_study_lecture import visible_text
from parse_word import _image_tag, build_question_rich_content, extract_sub_question
from word_content import A, W, _paragraph_tokens
from word_drawing import WP, WPG, drawing_asset, resolve_drawings, _package


class LectureGlyphs(unittest.TestCase):
    def test_floating_shape_does_not_hide_the_next_subquestion(self):
        image = '<img src="question-asset://abc" />'
        self.assertEqual(extract_sub_question(image + '(3) Δv'), ('(3)', image + 'Δv'))
        self.assertEqual(extract_sub_question(image + 'Δv'), (None, image + 'Δv'))

    def test_symbol_glyphs_are_context_sensitive(self):
        p = ET.fromstring(f'''<w:p xmlns:w="{W}"><w:r><w:t>pqD</w:t></w:r>
          <w:r><w:rPr><w:rFonts w:ascii="Symbol" w:hAnsi="Symbol" w:eastAsia="Arial"/></w:rPr>
          <w:t>p&#xF071;&#xF044;&#xF0D7;Þ</w:t><w:instrText>q</w:instrText></w:r>
          <w:r><w:sym w:font="Symbol" w:char="F0DE"/><w:sym w:font="Symbol" w:char="F0D7"/></w:r>
          <w:r><w:rPr><w:rFonts w:ascii="Wingdings"/></w:rPr><w:t>&#xF06C;</w:t></w:r></w:p>''')
        tokens = _paragraph_tokens(p, 'word/document.xml', 0, None, {})
        expected = 'pqDπθΔ⋅⇒⇒⋅\uf06c'
        self.assertEqual(visible_text(p), expected)
        self.assertEqual(''.join(t.text for t in tokens if t.kind == 'text'), expected)
        self.assertEqual([t.text for t in tokens if t.kind == 'field_instruction'], ['θ'])

    def test_only_selected_groups_are_rendered_and_failure_is_visible(self):
        p = ET.fromstring(f'''<w:p xmlns:w="{W}" xmlns:wp="{WP}" xmlns:a="{A}" xmlns:wpg="{WPG}">
            <w:r><w:drawing><wp:inline><wp:extent cx="5000" cy="4000"/>
            <a:graphic><a:graphicData><wpg:wgp/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>''')
        token, = _paragraph_tokens(p, 'word/document.xml', 0, None, {})
        self.assertEqual(token.kind, 'drawing_group')
        drawing = ET.fromstring(token.xml)
        ET.SubElement(drawing.find(f".//{{{WPG}}}wgp"), f"{{{W}}}instrText")
        with self.assertRaises(ValueError):
            _package(ET.tostring(drawing, encoding="unicode"), None)
        asset = drawing_asset(token.xml)
        tag = _image_tag(asset)
        for success in (True, False):
            q = {"sub_questions": [{"content": tag}], "assets": [asset]}
            mapped = {asset["content_hash"]: {"asset_type": "image", "content_hash": "a"*64}} if success else {}
            with patch("word_drawing.render_groups", return_value=mapped) as render:
                resolve_drawings([q], _image_tag)
                render.assert_called_once()
            self.assertEqual(q["has_image"], success)
            self.assertEqual(bool(q.get("drawing_needs_review")), not success)
            self.assertNotIn("_drawing", str(q))
            self.assertEqual("a"*64 in q["sub_questions"][0]["content"], success)

    def test_answer_flags_only_for_exact_option_labels(self):
        for answer, expected in [('AC', [True, False, True]), ('A = 3', [False]*3), ('D', [False]*3)]:
            q = {'options': [{'label': x, 'content': x} for x in 'ABC'], 'answer': answer}
            result = build_question_rich_content(q)
            self.assertEqual([option['isCorrect'] for option in result['sections']['options']], expected)
