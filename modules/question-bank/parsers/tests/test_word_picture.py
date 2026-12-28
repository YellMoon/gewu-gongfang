import base64
import hashlib
import io
import pathlib
import sys
import unittest
from xml.etree import ElementTree as ET
from PIL import Image

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from word_picture import DRAWING, REL, apply_word_crop


class CroppedPictures(unittest.TestCase):
    def setUp(self):
        self.asset = {'file_name':'diagram.png', 'rel_id':'rId7'}
        with Image.new('RGB', (6, 4), 'red') as pic:
            pic.paste('blue', (0, 2, 6, 4))
            stream = io.BytesIO()
            pic.save(stream, 'PNG')
            self.asset['data_url'] = 'data:image/png;base64,' + base64.b64encode(stream.getvalue()).decode()

    def crop(self, margins, rel='rId7'):
        result = dict(self.asset)
        source = ET.fromstring(f'<fill xmlns:a="{DRAWING[1:-1]}" xmlns:r="{REL[1:-1]}">'
                               f'<a:blip r:embed="{rel}"/><a:srcRect {margins}/></fill>')
        apply_word_crop(result, source)
        return result

    def image(self, asset):
        data = base64.b64decode(asset['data_url'].split(',')[1])
        self.assertEqual(hashlib.sha256(data).hexdigest(), asset['content_hash'])
        return Image.open(io.BytesIO(data))

    def test_two_crops_of_the_same_reference(self):
        top, bottom = self.crop('b="50%"'), self.crop('t="50000"')
        self.assertNotEqual(top['file_name'], bottom['file_name'])
        with self.image(top) as a, self.image(bottom) as b:
            self.assertEqual((6, 2), a.size)
            self.assertEqual((255, 0, 0), a.getpixel((0, 0))[:3])
            self.assertEqual((0, 0, 255), b.getpixel((0, 0))[:3])
        self.assertEqual(self.asset, self.crop('t="50000"', 'rId6'))
        self.assertEqual(self.asset, self.crop('b="0"'))

    def test_negative_padding_and_invalid_rect(self):
        with self.image(self.crop('l="-50000"')) as pic:
            self.assertEqual((9, 4), pic.size)
            self.assertEqual(0, pic.getpixel((0, 0))[3])
        for margins in ('t="90000" b="10000"', 'r="NaN%"'):
            self.assertTrue(self.crop(margins)['crop_needs_review'])
