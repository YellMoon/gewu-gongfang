"""Word package comparisons must prefer a missed duplicate over a lost version."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
import warnings
import zipfile

import study_word_identity as identity


NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
W = f'xmlns:w="{NS}"'
DOC = f'''<w:document {W} xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"
 xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml">
<w:body><w:p w:rsidR="AB" w14:paraId="1234">
<w:pPr><w:numPr><w:numId w:val="3"/></w:numPr></w:pPr>
<w:r><w:t>已知初速度为 10 m/s，求动量。</w:t></w:r>
<m:oMath><m:r><m:t>p=mv</m:t></m:r></m:oMath>
<w:r><w:t>A．不变</w:t></w:r><w:commentReference w:id="5"/>
</w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>第1次</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
<w:p><w:r><w:t>【解析】方向向左</w:t></w:r></w:p></w:body></w:document>'''
PARTS = {
    'word/document.xml': DOC,
    'word/numbering.xml': f'<w:numbering {W}><w:start w:val="5"/></w:numbering>',
    'word/comments.xml': f'<w:comments {W}><w:comment w:id="5" w:date="old"><w:t>答案A</w:t></w:comment></w:comments>',
    'word/_rels/document.xml.rels': '<Relationships><Relationship Id="r1" Target="media/a.png"/></Relationships>',
    'word/header1.xml': f'<w:hdr {W}><w:t>2026 届选考复习</w:t></w:hdr>',
    'word/footer1.xml': f'<w:ftr {W}><w:t>浙江</w:t></w:ftr>',
    'word/media/a.png': b'\x89PNG-one',
    'word/media/b.png': b'\x89PNG-two',
    'word/embeddings/math.bin': b'\0a\0b',
    'word/settings.xml': f'<w:settings {W}><w:rsids><w:rsid w:val="AB"/></w:rsids></w:settings>',
    'docProps/core.xml': '<author>甲</author>',
    'docProps/app.xml': '<time>1</time>',
}


class WordIdentityTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.base = self.doc('动量专题')
        self.id = identity.identify(self.base)
        self.assertTrue(self.id['contentKey'].startswith('word:'), self.id)

    def doc(self, name, edits=None, reverse=False):
        parts = {**PARTS, **(edits or {})}
        out = self.root / (name + '.docx')
        with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED if reverse else zipfile.ZIP_STORED) as archive:
            for k in reversed(parts) if reverse else parts:
                archive.writestr(k, parts[k])
        return out

    def test_name_container_and_edit_metadata_are_ignored(self):
        copy = self.doc('副本 - 动量专题 v2.0（修订版）(1)', {
            'word/document.xml': DOC.replace('AB', 'CD').replace('1234', '5678'),
            'word/settings.xml': PARTS['word/settings.xml'].replace('AB', 'CD'),
            'word/comments.xml': PARTS['word/comments.xml'].replace('old', 'new'),
            'docProps/core.xml': '<author>乙</author>',
            'docProps/app.xml': '<time>2</time>',
        }, reverse=True)
        before = copy.read_bytes()
        data = identity.identify(copy)
        self.assertEqual(data['sha256'], hashlib.sha256(before).hexdigest())
        self.assertNotEqual(data['sha256'], self.id['sha256'])
        self.assertEqual(data['contentKey'], self.id['contentKey'])
        self.assertEqual(data['parts'], self.id['parts'])
        self.assertEqual(data['familyKey'], self.id['familyKey'])
        self.assertEqual(copy.read_bytes(), before)
        self.assertEqual(len(list(self.root.iterdir())), 2)

    def test_each_change_preserves_a_separate_version(self):
        edits = [('word/document.xml', DOC.replace(a, b)) for a, b in (
            ('10 m/s', '11 m/s'), ('10 m/s', '1 0 m/s'), ('A．不变', 'A．变化'),
            ('p=mv', 'p=2mv'), ('方向向左', '方向向右'), ('第1次', '第2次'),
            ('w:val="3"', 'w:val="4"'), ('w:id="5"', 'w:id="6"'),
            ('<m:t>p', '<m:t>P'))]
        edits += [
            ('word/comments.xml', PARTS['word/comments.xml'].replace('答案A', '答案B')),
            ('word/numbering.xml', PARTS['word/numbering.xml'].replace('"5"', '"6"')),
            ('word/_rels/document.xml.rels', PARTS['word/_rels/document.xml.rels'].replace('a.png', 'b.png')),
            ('word/header1.xml', PARTS['word/header1.xml'].replace('2026', '2027')),
            ('word/footer1.xml', PARTS['word/footer1.xml'].replace('浙江', '江苏')),
            ('word/media/a.png', b'\x89PNG-new'), ('word/embeddings/math.bin', b'\0a\0x'),
            ('word/media/extra.png', b'more'),
        ]
        keys = {self.id['contentKey']}
        for part, value in edits:
            with self.subTest(part=part):
                source = self.doc('动量专题（教师版）', {part: value})
                result = identity.identify(source)
                self.assertEqual(result['familyKey'], self.id['familyKey'])
                self.assertTrue(result['contentKey'].startswith('word:'))
                self.assertNotIn(result['contentKey'], keys)
                keys.add(result['contentKey'])

    def test_changed_parts_identify_what_differs(self):
        before = self.id['parts']
        self.assertEqual(set(before), {'正文与公式', '编号', '批注', '图片与对象', '页眉页脚', '其他'})
        self.assertTrue(all(len(h) == 64 for h in before.values()))
        edited = self.doc('动量专题（修改）', {
            'word/document.xml': DOC.replace('p=mv', 'p=2mv'),
            'word/comments.xml': PARTS['word/comments.xml'].replace('答案A', '答案C'),
            'word/media/b.png': b'changed',
        }, reverse=True)
        after = identity.identify(edited)['parts']
        self.assertEqual({key for key in before if before[key] != after[key]},
                         {'正文与公式', '批注', '图片与对象'})

    def test_byte_only_when_unsafe_or_unsupported(self):
        self.base.with_suffix('.doc').write_bytes(b'old')
        damaged = self.root / '损坏.docx'
        damaged.write_bytes(b'not a zip')
        duplicate = self.doc('重名组件')
        with warnings.catch_warnings(), zipfile.ZipFile(duplicate, 'a') as z:
            warnings.simplefilter('ignore', UserWarning)
            z.writestr('word/document.xml', DOC)
        paths = [self.base.with_suffix('.doc'), damaged, duplicate,
                 self.doc('畸形', {'word/comments.xml': '<w:'}),
                 self.doc('文档类型', {'word/document.xml': '<!DOCTYPE x>' + DOC}),
                 self.doc('路径异常', {'../outside': 'invalid'})]
        for source in paths:
            with self.subTest(source=source.name):
                data = identity.identify(source)
                self.assertIn('字节', data['warning'])
                self.assertEqual(data['contentKey'], 'raw:' + hashlib.sha256(source.read_bytes()).hexdigest())
                self.assertNotIn('parts', data)

    def test_limits_fall_back_without_extraction(self):
        for field in ('MAX_PARTS', 'MAX_EXPANDED', 'MAX_XML'):
            with self.subTest(limit=field), mock.patch.object(identity, field, 1):
                data = identity.identify(self.base)
                self.assertEqual(data['contentKey'], 'raw:' + self.id['sha256'])
                self.assertIn('上限', data['warning'])
        with mock.patch.object(identity, 'MAX_FILE', 1):
            self.assertEqual(identity.identify(self.base)['contentKey'], '')

    def test_pdf_lock_file_and_missing_input_never_count_as_matches(self):
        for name in ('同名.pdf', '~$动量.docx', '.隐藏.docx', '不存在.docx'):
            path = self.root / name
            if name != '不存在.docx':
                path.write_bytes(self.base.read_bytes())
            result = identity.identify(path)
            self.assertEqual((result['sha256'], result['contentKey']), ('', ''))
            self.assertTrue(result['warning'])

    def test_cli_order_and_input_checks(self):
        def run(value):
            return subprocess.run([sys.executable, '-I', '-B', '-X', 'utf8', identity.__file__],
                                  input=json.dumps(value, ensure_ascii=False).encode('utf8'),
                                  capture_output=True, timeout=20)
        copy = self.doc('动量专题（修订版）', reverse=True)
        batch = run([str(self.base), str(self.root / '无.docx'), str(copy)])
        self.assertEqual(batch.returncode, 0, batch.stderr)
        left, missing, right = json.loads(batch.stdout)
        self.assertEqual(left, self.id)
        self.assertEqual(missing['contentKey'], '')
        self.assertEqual(left['contentKey'], right['contentKey'])
        self.assertEqual(run(['relative.docx']).returncode, 2)
        self.assertEqual(run({'files': []}).returncode, 2)


if __name__ == '__main__':
    unittest.main()
