from __future__ import annotations

import sys
import unittest
from pathlib import Path


PARSER_DIR = Path(__file__).resolve().parents[1]
if str(PARSER_DIR) not in sys.path:
    sys.path.insert(0, str(PARSER_DIR))

from docx_fixture import DocxFixture  # noqa: E402
from formula_mathtype import clear_mathtype_cache, mathtype_cache_key, set_cached_mathml  # noqa: E402
from test_word_content import paragraph_xml, relationships_xml  # noqa: E402
from word_formula_import import import_part_formulas  # noqa: E402


MATHML = '<math xmlns="http://www.w3.org/1998/Math/MathML"><msqrt><mi>x</mi></msqrt></math>'


class WordFormulaImportTests(unittest.TestCase):
    def setUp(self) -> None:
        clear_mathtype_cache()
        set_cached_mathml(mathtype_cache_key(b"DOC-OLE"), MATHML)
        set_cached_mathml(mathtype_cache_key(b"COMMENT-OLE"), MATHML)
        self.fixture = (
            DocxFixture()
            .add("word/document.xml", paragraph_xml())
            .add("word/comments.xml", paragraph_xml(comment=True))
            .add("word/_rels/document.xml.rels", relationships_xml("document"))
            .add("word/_rels/comments.xml.rels", relationships_xml("comment"))
            .add("word/embeddings/document.bin", b"DOC-OLE")
            .add("word/embeddings/comment.bin", b"COMMENT-OLE")
            .add("word/media/document.png", b"DOC-IMAGE")
            .add("word/media/comment.png", b"COMMENT-IMAGE")
        )
        self.path = self.fixture.write()

    def tearDown(self) -> None:
        self.fixture.cleanup()
        clear_mathtype_cache()

    def test_document_and_comment_import_all_three_formula_sources(self):
        document = import_part_formulas(self.path, "word/document.xml")[0]
        comment = import_part_formulas(self.path, "word/comments.xml")[0]

        self.assertEqual([item["source"]["source_format"] for item in document.formulas], ["omml", "eq_field", "mathtype"])
        self.assertEqual([item["canonical_latex"] for item in document.formulas], [r"\frac{a}{b}", r"\frac{1}{2}", r"\sqrt{x}"])
        self.assertEqual([item["canonical_latex"] for item in comment.formulas], [r"\frac{a}{b}", r"\frac{1}{2}", r"\sqrt{x}"])
        self.assertEqual(comment.comment_id, "5")
        self.assertEqual(comment.formulas[2]["source"]["payload_ref"], "word/embeddings/comment.bin")
        self.assertEqual(comment.formulas[2]["source"]["preview_ref"], "word/media/comment.png")

    def test_formula_ids_are_stable_and_raw_ole_never_enters_public_projection(self):
        first = import_part_formulas(self.path, "word/document.xml")[0].formulas
        second = import_part_formulas(self.path, "word/document.xml")[0].formulas

        self.assertEqual([item["id"] for item in first], [item["id"] for item in second])
        self.assertNotIn("DOC-OLE", repr(first))

    def test_each_ole_uses_its_own_preview_without_dropping_a_standalone_occurrence(self):
        # The two previews have the same relationship IDs as the images in
        # their VML shapes. The last WMF reuses a file but is not a preview.
        comments = '''<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:v="urn:schemas-microsoft-com:vml"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
          <w:comment w:id="260"><w:p>
            <w:r><w:object><v:shape id="s1"><v:imagedata r:id="p1"/></v:shape>
              <o:OLEObject ShapeID="s1" r:id="o1"/></w:object></w:r>
            <w:r><w:t>，</w:t></w:r>
            <w:r><w:object><v:shape id="s2"><v:imagedata r:id="p2"/></v:shape>
              <o:OLEObject ShapeID="s2" r:id="o2"/></w:object></w:r>
            <w:r><w:t>；</w:t><w:pict><v:shape><v:imagedata r:id="p2"/></v:shape></w:pict></w:r>
          </w:p></w:comment></w:comments>'''
        rels = '''<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="p1" Type="image" Target="media/a.wmf"/>
          <Relationship Id="p2" Type="image" Target="media/b.wmf"/>
          <Relationship Id="o1" Type="oleObject" Target="embeddings/a.bin"/>
          <Relationship Id="o2" Type="oleObject" Target="embeddings/b.bin"/>
        </Relationships>'''
        self.fixture.add("word/comments.xml", comments).add("word/_rels/comments.xml.rels", rels)
        for name, value in (("a", "v"), ("b", "x")):
            payload = name.encode()
            preview = b"MathTypeUU" + payload
            xml = "<math><mi>%s</mi></math>" % value
            self.fixture.add("word/embeddings/%s.bin" % name, payload).add("word/media/%s.wmf" % name, preview)
            set_cached_mathml(mathtype_cache_key(payload), xml)
            set_cached_mathml(mathtype_cache_key(preview, ".wmf"), xml)
        formulas = import_part_formulas(self.fixture.write(), "word/comments.xml")[0].formulas
        self.assertEqual([f["canonical_latex"] for f in formulas], ["v", "x", "x"])
        self.assertEqual([f["source"]["content_index"] for f in formulas], [0, 3, 6])
        self.assertEqual([f["source"]["preview_ref"] for f in formulas],
                         ["word/media/a.wmf", "word/media/b.wmf", "word/media/b.wmf"])


if __name__ == "__main__":
    unittest.main()
