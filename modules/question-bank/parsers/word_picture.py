"""Honor DrawingML picture crops, including two different views of one part."""
import base64
import hashlib
import io
import math
from pathlib import PurePosixPath

DRAWING = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
REL = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"


def _fraction(value):
    fraction = float(value[:-1]) / 100 if value.endswith('%') else int(value) / 100000
    if not math.isfinite(fraction) or abs(fraction) > 2:
        raise ValueError('invalid image margin')
    return fraction


def apply_word_crop(asset, container):
    if container is None:
        return
    for fill in container.iter():
        crop = fill.find(DRAWING + 'srcRect')
        if crop is None:
            continue
        image = fill.find(DRAWING + 'blip')
        if image is None or image.get(REL + 'embed') != asset.get('rel_id'):
            continue
        try:
            l, t, r, b = (_fraction(crop.get(side, '0')) for side in 'ltrb')
            if not any((l, t, r, b)):
                return
            from PIL import Image
            raw = base64.b64decode(asset['data_url'].split(',', 1)[1], validate=True)
            with Image.open(io.BytesIO(raw)) as original:
                w, h = original.size
                box = (round(l*w), round(t*h), round((1-r)*w), round((1-b)*h))
                width, height = box[2]-box[0], box[3]-box[1]
                if min(width, height) < 1 or max(w*h, width*height) > 24000000:
                    raise ValueError('invalid crop size')
                if box == (0, 0, w, h):
                    return
                # Negative margins add transparent space, not a black border.
                result = original.convert('RGBA').crop(box)
                buffer = io.BytesIO()
                result.save(buffer, format='PNG')
                data = buffer.getvalue()
                if len(data) > 64*1024*1024:
                    raise ValueError('image too large')
            digest = hashlib.sha256(data).hexdigest()
            asset.update(file_name=f"{PurePosixPath(asset['file_name']).stem}-{digest[:16]}.png",
                         mime_type='image/png', size_bytes=len(data), content_hash=digest,
                         data_url='data:image/png;base64,' + base64.b64encode(data).decode('ascii'))
        except (ImportError, OSError, ValueError, OverflowError, SyntaxError, IndexError):
            # Do not silently present a hidden or different part of a diagram.
            asset['crop_needs_review'] = True
        return
