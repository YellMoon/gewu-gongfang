"""Render only referenced, self-contained Word drawing groups as question images.

The original document is never opened in Office. A short-lived package contains
one drawing, no user document relationships, active fields or macros. The PNG
travels through the ordinary hashed asset path. Unsupported diagrams need review.
"""
from __future__ import annotations

import base64
import hashlib
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import tempfile
import xml.etree.ElementTree as ET
import zipfile

from word_content import W, A, R

WP = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
WPG = "http://schemas.microsoft.com/office/word/2010/wordprocessingGroup"
MAX_GROUPS = 32
MAX_XML = 2 * 1024 * 1024
MAX_PNG = 4 * 1024 * 1024


def drawing_asset(xml):
    key = "drawing-" + hashlib.sha256(xml.encode("utf-8")).hexdigest()
    return {"asset_type": "image", "file_name": key + ".png", "content_hash": key, "_drawing": xml}


def _package(xml, path):
    if len(xml) > MAX_XML:
        raise ValueError("diagram too large")
    drawing = ET.fromstring(xml)
    size = drawing.find(f".//{{{WP}}}extent")
    graphic = drawing.find(f".//{{{A}}}graphic")
    if size is None or graphic is None or graphic.find(f".//{{{WPG}}}wgp") is None:
        raise ValueError("missing drawing geometry")
    cx, cy = int(size.get("cx", "0")), int(size.get("cy", "0"))
    if not (0 < cx <= 19050000 and 0 < cy <= 19050000):
        raise ValueError("invalid bounds")
    # Only static drawing data, textbox paragraphs and text styling. Never
    # follow references to files, URLs, field instructions or nested objects.
    text_tags = set(("txbxContent p pPr r rPr t rFonts sz szCs i b iCs bCs color "
                     "ind vertAlign spacing jc u br lang noProof kern position "
                     "pStyle rStyle shd tab tabs strike highlight").split())
    for node in graphic.iter():
        ns, _, tag = node.tag.rpartition("}")
        if ((ns == "{" + W and tag not in text_tags) or tag in
                {"oleObj", "blip", "hlinkClick", "hlinkHover", "fld", "externalData"}
                or any(k.startswith("{" + R + "}") for k in node.attrib)):
            raise ValueError("diagram requires external content")
    width = max(720, round(cx / 635) + 160)
    height = max(720, round(cy / 635) + 720)
    doc = ET.fromstring(
        f'<w:document xmlns:w="{W}" xmlns:wp="{WP}"><w:body><w:p><w:r><w:drawing>'
        f'<wp:inline><wp:extent cx="{cx}" cy="{cy}"/><wp:docPr id="1" name="Diagram"/>'
        f'</wp:inline></w:drawing></w:r></w:p><w:sectPr><w:pgSz w:w="{width}" w:h="{height}"/>'
        '<w:pgMar w:top="0" w:right="0" w:bottom="0" w:left="0" w:header="0" w:footer="0" w:gutter="0"/>'
        '</w:sectPr></w:body></w:document>')
    doc.find(f".//{{{WP}}}inline").append(graphic)
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("[Content_Types].xml",
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
        archive.writestr("_rels/.rels",
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
        archive.writestr("word/document.xml", ET.tostring(doc, encoding="utf-8", xml_declaration=True))
    return cx / 9525


_RENDER = r"""
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
$word=New-Object -ComObject Word.Application
try {
    $word.Visible=$false
    $word.DisplayAlerts=0
    $word.AutomationSecurity=3
    foreach ($file in Get-ChildItem -LiteralPath $env:GEWU_FIG_DIR -Filter '*.docx' -File) {
        $doc=$mem=$meta=$bmp=$g=$null
        try {
            $name=$file.FullName
            $yes=$true
            $no=$false
            $doc=$word.Documents.Open([ref]$name,[ref]$no,[ref]$yes,[ref]$no)
            if (($doc.InlineShapes.Count+$doc.Shapes.Count) -ne 1) { continue }
            $range=$doc.Content.Paragraphs.Item(1).Range
            $mem=[System.IO.MemoryStream]::new([byte[]]$range.EnhMetaFileBits)
            $meta=[System.Drawing.Imaging.Metafile]::new($mem)
            $scale=[Math]::Min(1.0,2048.0/[Math]::Max($meta.Width,$meta.Height))
            $bmp=[System.Drawing.Bitmap]::new([int]($meta.Width*$scale),[int]($meta.Height*$scale))
            $g=[System.Drawing.Graphics]::FromImage($bmp)
            $g.Clear([System.Drawing.Color]::White)
            $g.DrawImage($meta,0,0,$bmp.Width,$bmp.Height)
            $bmp.Save($file.FullName+'.png',[System.Drawing.Imaging.ImageFormat]::Png)
        } catch { continue }
        finally {
            foreach ($resource in @($g,$bmp,$meta,$mem)) {
                if ($null -ne $resource) { $resource.Dispose() }
            }
            if ($null -ne $doc) { $discard=0; $doc.Close([ref]$discard) }
        }
    }
} finally { $discard=0; $word.Quit([ref]$discard) }
"""


def render_groups(groups):
    if not groups or os.name != "nt":
        return {}
    assets = {}
    with tempfile.TemporaryDirectory(prefix="gewu-drawings-") as folder:
        if shutil.disk_usage(folder).free < 256 * 1024 * 1024:
            return {}
        files = {}
        for i, (key, xml) in enumerate(groups.items()):
            if i >= MAX_GROUPS:
                break
            path = Path(folder) / f"{i}.docx"
            try:
                files[key] = (path, _package(xml, path))
            except (ValueError, ET.ParseError, OSError):
                continue
        if not files:
            return {}
        shell = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32/WindowsPowerShell/v1.0/powershell.exe"
        subprocess.run([str(shell), "-NoProfile", "-NonInteractive", "-Command", _RENDER],
                       env={**os.environ, "GEWU_FIG_DIR": folder}, timeout=45,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                       creationflags=subprocess.CREATE_NO_WINDOW, check=True)
        for key, (path, display_width) in files.items():
            dest = Path(str(path) + ".png")
            if not dest.is_file() or not 100 < dest.stat().st_size <= MAX_PNG:
                continue
            data = dest.read_bytes()
            if not data.startswith(b"\x89PNG\r\n\x1a\n"):
                continue
            width, height = struct.unpack(">II", data[16:24])
            if not (0 < width <= 2048 and 0 < height <= 2048):
                continue
            assets[key] = {
                "asset_type": "image", "file_name": key + ".png", "source_part": "word/drawings/" + key,
                "content_hash": hashlib.sha256(data).hexdigest(), "mime_type": "image/png",
                "display_width": display_width, "display_height": display_width * height / width,
                "size_bytes": len(data), "data_url": "data:image/png;base64," + base64.b64encode(data).decode("ascii"),
            }
    return assets


def resolve_drawings(questions, image_tag):
    groups = {a["content_hash"]: a["_drawing"] for q in questions for a in q.get("assets", []) if "_drawing" in a}
    if not groups:
        return
    try:
        rendered = render_groups(groups)
    except (OSError, subprocess.SubprocessError):
        rendered = {}

    for q in questions:
        if not any("_drawing" in a for a in q.get("assets", [])):
            continue
        def replace(match):
            key = match[1]
            if key in rendered:
                return image_tag(rendered[key])
            q["drawing_needs_review"] = True
            return "【Word 组合图需核对】"

        for row in [q, *q.get("options", []), *q.get("sub_questions", [])]:
            if isinstance(row, dict):
                for field in ("stem", "content", "answer", "analysis", "explanation", "text", "title"):
                    if isinstance(row.get(field), str):
                        row[field] = re.sub(r'<img\b[^>]*src="question-asset://(drawing-[a-f0-9]{64})"[^>]*>', replace, row[field])
        q["assets"] = [rendered.get(a["content_hash"], a) for a in q["assets"]
                       if "_drawing" not in a or a["content_hash"] in rendered]
        q["has_image"] = any(a["asset_type"] == "image" for a in q["assets"])
