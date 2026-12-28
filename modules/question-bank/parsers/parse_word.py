#!/usr/bin/env python3
"""Word question parser for the question-bank import pipeline.

Usage: python parse_word.py <file_path> <source_type> [knowledge_tree_path]
source_type: lecture | exam | auto
"""

import io
import base64
import hashlib
import html
from html.parser import HTMLParser
import json
import mimetypes
import os
import re
import subprocess
import sys
import tempfile
import uuid
import zipfile
import xml.etree.ElementTree as ET

# The embedded desktop Python runtime uses an isolated ``._pth`` file and does
# not automatically put the script directory on ``sys.path``.  Keep parser
# siblings importable in that runtime as well as in a normal Python install.
PARSER_DIR = os.path.dirname(os.path.abspath(__file__))
if PARSER_DIR not in sys.path:
    sys.path.insert(0, PARSER_DIR)

from metafile_image import convert_wmf_to_png

from formula_omml import convert_omml_to_latex
from word_formula_import import import_part_formulas
from word_content import read_word_part
from word_drawing import drawing_asset, resolve_drawings
from word_symbols import SYMBOL_FONT_MAP

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8")
sys.stderr = io.TextIOWrapper(sys.stderr.buffer, encoding="utf-8")


QUESTION_RE = re.compile(r"^(\d+)[\.\u3001\uff0e]\s*(.*)")
OPTION_RE = re.compile(r"^([A-G])[\.\uff0e]\s*(.*)", re.I)
SUB_QUESTION_RE = re.compile(r"^(?:[\(\uff08](\d+)[\)\uff09]|([\u2460\u2461\u2462\u2463\u2464\u2465\u2466\u2467\u2468\u2469]))\s*(.*)")
EXAM_SECTION_RE = re.compile(r"^[\u4e00\u4e8c\u4e09\u56db\u4e94\u516d\u4e03\u516b\u4e5d\u5341]+[\u3001\uff0e\.\s]*(\u5355\u9009\u9898|\u591a\u9009\u9898|\u9009\u62e9\u9898|\u5b9e\u9a8c\u9898|\u89e3\u7b54\u9898|\u7efc\u5408\u9898|\u586b\u7a7a\u9898)")
ANSWER_TITLE_RE = re.compile(r"^(?:\u300a.*?\u300b\s*)?(?:\u53c2\u8003\u7b54\u6848|\u7b54\u6848\u4e0e\u89e3\u6790|\u7b54\u6848\u53ca\u89e3\u6790|\u7b54\u6848)")
ANALYSIS_MARK_RE = re.compile(r"\u3010(?!\u7b54\u6848)[^】]+\u3011")


def extract_question_number(text):
    match = QUESTION_RE.match(text)
    if match:
        return int(match.group(1)), match.group(2).strip()
    match = re.match(r"^\s*((?:<img\b[^>]*>\s*)+)(\d+)[\.\u3001\uff0e]\s*(.*)", text or "", flags=re.I | re.S)
    if match:
        return int(match.group(2)), (match.group(1) + match.group(3)).strip()
    return None, text


def read_numbering_definitions(file_path):
    namespace = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
    try:
        with zipfile.ZipFile(file_path, "r") as archive:
            if "word/numbering.xml" not in archive.namelist():
                return {}
            root = ET.fromstring(archive.read("word/numbering.xml"))
            num_to_abstract = {}
            for num in root.findall("w:num", namespace):
                num_id = num.attrib.get(f"{{{namespace['w']}}}numId")
                abstract = num.find("w:abstractNumId", namespace)
                if num_id and abstract is not None:
                    num_to_abstract[num_id] = abstract.attrib.get(f"{{{namespace['w']}}}val")

            abstract_levels = {}
            for abstract in root.findall("w:abstractNum", namespace):
                abstract_id = abstract.attrib.get(f"{{{namespace['w']}}}abstractNumId")
                levels = {}
                for level in abstract.findall("w:lvl", namespace):
                    ilvl = level.attrib.get(f"{{{namespace['w']}}}ilvl", "0")
                    lvl_text = level.find("w:lvlText", namespace)
                    num_fmt = level.find("w:numFmt", namespace)
                    start = level.find("w:start", namespace)
                    levels[ilvl] = {
                        "text": lvl_text.attrib.get(f"{{{namespace['w']}}}val", "") if lvl_text is not None else "",
                        "format": num_fmt.attrib.get(f"{{{namespace['w']}}}val", "") if num_fmt is not None else "",
                        "start": int(start.attrib.get(f"{{{namespace['w']}}}val", "1")) if start is not None else 1,
                    }
                abstract_levels[abstract_id] = levels

            definitions = {}
            for num_id, abstract_id in num_to_abstract.items():
                definitions[num_id] = abstract_levels.get(abstract_id, {})
            return definitions
    except Exception:
        return {}


def paragraph_numbering(paragraph):
    try:
        num_pr = paragraph._p.pPr.numPr if paragraph._p.pPr is not None else None
        if num_pr is None or num_pr.numId is None:
            return None
        num_id = str(num_pr.numId.val)
        ilvl = str(num_pr.ilvl.val) if num_pr.ilvl is not None else "0"
        return num_id, ilvl
    except Exception:
        return None


def _rels_for_part(archive, rel_path, base_prefix="word/"):
    rels = {}
    if rel_path not in archive.namelist():
        return rels
    root = ET.fromstring(archive.read(rel_path))
    for rel in root:
        rid = rel.attrib.get("Id")
        target = rel.attrib.get("Target", "")
        rel_type = rel.attrib.get("Type", "")
        if not rid or not target:
            continue
        if target.startswith("/"):
            full = target.lstrip("/")
        elif target.startswith("word/"):
            full = target
        else:
            full = os.path.normpath(base_prefix + target).replace("\\", "/")
        rels[rid] = {"target": full, "type": rel_type}
    return rels


def read_style_names_from_archive(archive):
    ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
    if "word/styles.xml" not in archive.namelist():
        return {}
    try:
        root = ET.fromstring(archive.read("word/styles.xml"))
        styles = {}
        for style in root.findall(".//w:style", ns):
            style_id = style.attrib.get("{%s}styleId" % ns["w"], "")
            name_node = style.find("./w:name", ns)
            name = name_node.attrib.get("{%s}val" % ns["w"], "") if name_node is not None else ""
            if style_id:
                styles[style_id] = name or style_id
        return styles
    except Exception:
        return {}


def read_docx_comments(file_path):
    namespace = {
        "w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
        "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
        "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
        "v": "urn:schemas-microsoft-com:vml",
        "wp": "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
        "o": "urn:schemas-microsoft-com:office:office",
        "m": "http://schemas.openxmlformats.org/officeDocument/2006/math",
    }
    try:
        with zipfile.ZipFile(file_path, "r") as archive:
            if "word/comments.xml" not in archive.namelist():
                return {}
            root = ET.fromstring(archive.read("word/comments.xml"))
            rels = _rels_for_part(archive, "word/_rels/comments.xml.rels")
            comments = {}
            for comment in root.findall(".//w:comment", namespace):
                comment_id = comment.attrib.get(f"{{{namespace['w']}}}id")
                texts = []
                for paragraph in comment.findall(".//w:p", namespace):
                    inline_assets = []
                    text = _paragraph_text_with_markup(paragraph, namespace, archive, rels, bool(paragraph.findall(".//o:OLEObject", namespace)), inline_assets)
                    if text:
                        texts.append(text)
                if comment_id:
                    comments[comment_id] = "\n".join(texts).strip()
            return comments
    except Exception:
        return {}


def read_docx_comment_assets(file_path):
    namespace = {
        "w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
        "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
        "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
        "v": "urn:schemas-microsoft-com:vml",
        "wp": "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
        "o": "urn:schemas-microsoft-com:office:office",
        "m": "http://schemas.openxmlformats.org/officeDocument/2006/math",
    }
    assets = []
    seen = set()
    try:
        with zipfile.ZipFile(file_path, "r") as archive:
            if "word/comments.xml" not in archive.namelist():
                return []
            root = ET.fromstring(archive.read("word/comments.xml"))
            rels = _rels_for_part(archive, "word/_rels/comments.xml.rels")
            for paragraph in root.findall(".//w:p", namespace):
                inline_assets = []
                _paragraph_text_with_markup(paragraph, namespace, archive, rels, bool(paragraph.findall(".//o:OLEObject", namespace)), inline_assets)
                for asset in inline_assets:
                    key = asset.get("content_hash")
                    if key and key not in seen:
                        assets.append(asset)
                        seen.add(key)
    except Exception:
        return []
    return assets


def read_paragraph_comment_refs(file_path):
    namespace = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
    try:
        with zipfile.ZipFile(file_path, "r") as archive:
            if "word/document.xml" not in archive.namelist():
                return []
            root = ET.fromstring(archive.read("word/document.xml"))
            refs_by_paragraph = []
            for paragraph in root.findall(".//w:p", namespace):
                refs = []
                for node in paragraph.findall(".//w:commentReference", namespace) + paragraph.findall(".//w:commentRangeStart", namespace) + paragraph.findall(".//w:commentRangeEnd", namespace):
                    comment_id = node.attrib.get(f"{{{namespace['w']}}}id")
                    if comment_id and comment_id not in refs:
                        refs.append(comment_id)
                refs_by_paragraph.append(refs)
            return refs_by_paragraph
    except Exception:
        return []


def extract_numbered_items(doc, file_path):
    definitions = read_numbering_definitions(file_path)
    comments = read_docx_comments(file_path)
    comment_formula_rows = import_part_formulas(file_path, "word/comments.xml")
    comment_formulas = {}
    for row in comment_formula_rows:
        if row.comment_id:
            comment_formulas.setdefault(row.comment_id, []).extend(row.formulas)
    counters = {}
    items = []
    xml_items = extract_numbered_items_from_xml(file_path, definitions, comments, counters, comment_formulas)
    if xml_items:
        return xml_items

    comment_refs = read_paragraph_comment_refs(file_path)
    for index, paragraph in enumerate(doc.paragraphs):
        text = clean_word_text(paragraph.text)
        numbering = paragraph_numbering(paragraph)
        number_label = ""
        number_kind = ""
        if numbering:
            num_id, ilvl = numbering
            level = definitions.get(num_id, {}).get(ilvl, {})
            lvl_text = level.get("text", "")
            if level.get("format") == "decimal" and "%1" in lvl_text and ilvl == "0":
                key = (num_id, ilvl)
                counters[key] = counters.get(key, level.get("start", 1) - 1) + 1
                number_label = lvl_text.replace("%1", str(counters[key]))
                if lvl_text.startswith("例"):
                    number_kind = "example"
                elif lvl_text in ("%1", "%1.", "%1．"):
                    number_kind = "practice"
        paragraph_comments = [
            comments[comment_id]
            for comment_id in (comment_refs[index] if index < len(comment_refs) else [])
            if comments.get(comment_id)
        ]
        style_name = getattr(getattr(paragraph, "style", None), "name", "") or ""
        items.append({
            "text": text,
            "number_label": number_label,
            "number_kind": number_kind,
            "comments": paragraph_comments,
            "is_heading": style_name.lower().startswith("heading") or "\u6807\u9898" in style_name,
        })
    return items


def normalize_operator_symbols(text):
    if not text:
        return ""
    protected_tags = []

    def protect_tag(match):
        token = "@@HTML_TAG_%d@@" % len(protected_tags)
        protected_tags.append(match.group(0))
        return token

    value = re.sub(r"<[^>]+>", protect_tag, text)
    value = value.replace("\u2212", "\uff0d").replace("+", "\uff0b").replace("-", "\uff0d")
    return re.sub(
        r"@@HTML_TAG_(\d+)@@",
        lambda m: protected_tags[int(m.group(1))] if int(m.group(1)) < len(protected_tags) else "",
        value,
    )


def clean_word_text(text):
    return normalize_operator_symbols(re.sub(r"\v+", "", (text or "").replace("\f", "\n")).strip())


def visible_space_text(text):
    if not text:
        return ""
    return re.sub(r" {2,}", lambda m: "&nbsp;" * len(m.group(0)), text.replace("\u3000", " "))


def _xml_bytes(node):
    try:
        return ET.tostring(node, encoding="unicode")
    except Exception:
        return ""

def _local_name(node):
    return node.tag.rsplit("}", 1)[-1]

def _first_child(node, name):
    for child in list(node):
        if _local_name(child) == name:
            return child
    return None


def _omml_val(node, child_name, default=""):
    child = _first_child(node, child_name) if node is not None else None
    if child is None:
        return default
    for key, value in child.attrib.items():
        if key.endswith("}val") or key == "val":
            return value
    return default


def _omml_fraction_type(node):
    fpr = _first_child(node, "fPr")
    return _omml_val(fpr, "type", "bar") if fpr is not None else "bar"

def _format_math_token(text):
    if not text:
        return ""
    if re.fullmatch(r"[A-Za-z]", text):
        return "<i>%s</i>" % text
    return re.sub(r"([A-Za-z])", r"<i>\1</i>", text)


UNIT_SYMBOLS = [
    "kg", "mol", "cd", "rad", "sr", "Hz", "Pa", "J", "W", "C", "V", "F", "Ω", "S", "Wb", "T", "H", "lm", "lx", "Bq", "Gy", "Sv", "kat",
    "m", "s", "A", "K", "N", "Pa", "J", "W", "C", "V", "F", "T", "H", "L", "eV", "MeV", "GeV", "min", "h",
]
UNIT_PREFIXES = ["Y", "Z", "E", "P", "T", "G", "M", "k", "h", "da", "d", "c", "m", "μ", "u", "n", "p", "f", "a", "z", "y"]


def _unit_tokens():
    tokens = set(UNIT_SYMBOLS)
    for prefix in UNIT_PREFIXES:
        for unit in UNIT_SYMBOLS:
            if unit in ("kg", "min", "mol", "rad", "sr"):
                continue
            tokens.add(prefix + unit)
    return sorted(tokens, key=len, reverse=True)


UNIT_PATTERN = r"(?:%s)(?:\s*(?:[·⋅*/\/]\s*|\^?-?\d+|<sup>-?\d+</sup>|\s+)(?:%s))*" % (
    "|".join(re.escape(token) for token in _unit_tokens()),
    "|".join(re.escape(token) for token in _unit_tokens()),
)


def normalize_physics_markup(text):
    if not text:
        return ""
    protected_tags = []

    def protect_tag(match):
        token = "@@QUESTION_MARKUP_%d@@" % len(protected_tags)
        protected_tags.append(match.group(0))
        return token

    text = re.sub(r"<[^>]+>", protect_tag, text)
    text = re.sub(r"(?<=\d)\s*(%s)" % UNIT_PATTERN, lambda m: " " + m.group(1), text)
    text = re.sub(r"@@QUESTION_MARKUP_(\d+)@@", lambda m: protected_tags[int(m.group(1))] if int(m.group(1)) < len(protected_tags) else "", text)
    return text

def _plain_math_text(node):
    if node is None:
        return ""
    tag = _local_name(node)
    if tag == "t":
        return node.text or ""
    return "".join(_plain_math_text(child) for child in list(node))

def _math_text(node):
    if node is None:
        return ""
    tag = _local_name(node)
    if tag == "t":
        return _format_math_token(node.text or "")
    if tag == "r":
        plain_style = False
        rpr = _first_child(node, "rPr")
        if rpr is not None:
            plain_style = any(_local_name(child) in ("nor", "lit") for child in list(rpr))
            plain_style = plain_style or any(_local_name(child) == "sty" and child.attrib.get("{http://schemas.openxmlformats.org/officeDocument/2006/math}val") in ("p", "plain") for child in list(rpr))
        if plain_style:
            return _plain_math_text(node)
        return "".join(_math_text(child) for child in list(node) if _local_name(child) != "rPr")
    if tag == "fName":
        return _plain_math_text(node)
    if tag in ("oMath", "oMathPara", "e", "num", "den", "deg", "sub", "sup"):
        return "".join(_math_text(child) for child in list(node))
    if tag == "f":
        num = _math_text(_first_child(node, "num"))
        den = _math_text(_first_child(node, "den"))
        if _omml_fraction_type(node) in ("lin", "skw"):
            return "%s/%s" % (num, den)
        return '<span class="omml-frac"><span class="omml-frac-num">%s</span><span class="omml-frac-den">%s</span></span>' % (num, den)
    if tag == "sSub":
        base = _math_text(_first_child(node, "e"))
        sub = _math_text(_first_child(node, "sub"))
        return "%s<sub>%s</sub>" % (base, sub)
    if tag == "sSup":
        base = _math_text(_first_child(node, "e"))
        sup = _math_text(_first_child(node, "sup"))
        return "%s<sup>%s</sup>" % (base, sup)
    if tag == "sSubSup":
        base = _math_text(_first_child(node, "e"))
        sub = _math_text(_first_child(node, "sub"))
        sup = _math_text(_first_child(node, "sup"))
        if not base:
            return '<span class="nuclear-left"><sup>%s</sup><sub>%s</sub></span>' % (sup, sub)
        return "%s<sub>%s</sub><sup>%s</sup>" % (base, sub, sup)
    if tag == "rad":
        deg = _math_text(_first_child(node, "deg"))
        body = _math_text(_first_child(node, "e"))
        latex = _math_latex(node)
        if latex:
            return _legacy_latex_span(latex)
        rad_class = "omml-rad"
        if not deg:
            return '<span class="%s"><span class="omml-rad-sign">&#8730;</span><span class="omml-rad-body">%s</span></span>' % (rad_class, body)
        return '<span class="%s"><span class="omml-rad-index">%s</span><span class="omml-rad-sign">&#8730;</span><span class="omml-rad-body">%s</span></span>' % (rad_class, deg, body)
    if tag == "nary":
        symbol = "".join(child.attrib.get("{http://schemas.openxmlformats.org/wordprocessingml/2006/main}val", "") for child in node.iter() if _local_name(child) == "chr") or "∑"
        sub = _math_text(_first_child(node, "sub"))
        sup = _math_text(_first_child(node, "sup"))
        body = _math_text(_first_child(node, "e"))
        return "%s%s%s%s" % (symbol, "<sub>%s</sub>" % sub if sub else "", "<sup>%s</sup>" % sup if sup else "", body)
    if tag == "d":
        body = _math_text(_first_child(node, "e"))
        return "(%s)" % body
    if tag == "bar":
        return r"$\overline{%s}$" % _math_text(_first_child(node, "e"))
    if tag == "groupChr":
        return _math_text(_first_child(node, "e"))
    if tag == "func":
        return "%s(%s)" % (_plain_math_text(_first_child(node, "fName")), _math_text(_first_child(node, "e")))
    return "".join(_math_text(child) for child in list(node))


def _legacy_latex_span(latex, formula_id=None):
    if not latex:
        return ""
    id_attr = ' data-formula-id="%s"' % html.escape(str(formula_id), quote=True) if formula_id else ""
    return '<span class="legacy-latex"%s data-latex="%s"></span>' % (id_attr, html.escape(latex, quote=True))


def _formula_span(formula):
    source = formula.get("source") or {}
    attrs = {
        "data-formula-id": formula.get("id"),
        "data-latex": formula.get("canonical_latex") or "",
        "data-conversion-status": formula.get("conversion_status") or "unknown",
        "data-source-format": source.get("source_format") or "unknown",
        "data-preview-ref": source.get("preview_ref") or formula.get("preview_ref") or "",
    }
    encoded = " ".join('%s="%s"' % (key, html.escape(str(value), quote=True)) for key, value in attrs.items() if value is not None)
    return '<span class="legacy-latex" %s></span>' % encoded


def _ensure_formula_markup(text, formulas):
    result = text or ""
    placed_ids = set(re.findall(r'data-formula-id=["\']([^"\']+)', result))
    for formula in formulas or []:
        latex = str(formula.get("canonical_latex") or "").strip() if isinstance(formula, dict) else ""
        formula_id = str(formula.get("id") or "") if isinstance(formula, dict) else ""
        if latex and (not formula_id or formula_id not in placed_ids):
            result += _legacy_latex_span(latex, formula.get("id"))
            if formula_id:
                placed_ids.add(formula_id)
    return result


def _formula_ids_in_markup(text):
    return set(re.findall(r'data-formula-id=["\']([^"\']+)', str(text or "")))


def _math_latex(node):
    if node is None:
        return ""
    return convert_omml_to_latex(node).canonical_latex or ""

def _asset_from_run_rel(archive, rels, rid, has_ole_object=False):
    if archive is None or not rid:
        return None
    rel = rels.get(rid or "") if rels else None
    return _asset_from_part(archive, rel.get("target") if rel else "", "formula_preview" if has_ole_object else "image", rid, rel.get("type") if rel else "")


EMU_PER_PIXEL = 9525


def _display_size_from_container(container, ns):
    extent = container.find(".//wp:extent", ns) if "wp" in ns else None
    if extent is not None:
        try:
            width = int(extent.attrib.get("cx", "0")) / EMU_PER_PIXEL
            height = int(extent.attrib.get("cy", "0")) / EMU_PER_PIXEL
            if width > 0 and height > 0:
                return {"display_width": width, "display_height": height}
        except Exception:
            pass
    shape = container if _local_name(container) == "shape" else container.find(".//v:shape", ns) if "v" in ns else None
    style = shape.attrib.get("style", "") if shape is not None else ""
    if style:
        width_match = re.search(r"width\s*:\s*([\d.]+)pt", style)
        height_match = re.search(r"height\s*:\s*([\d.]+)pt", style)
        if width_match and height_match:
            return {
                "display_width": float(width_match.group(1)) * 96 / 72,
                "display_height": float(height_match.group(1)) * 96 / 72,
            }
    return {}


def _image_tag(asset):
    src = "question-asset://%s" % asset.get("content_hash", "") if asset.get("content_hash") else asset.get("data_url", "")
    alt = asset.get("file_name", "image")
    width = asset.get("display_width")
    height = asset.get("display_height")
    size_attrs = ""
    if width and height:
        size_attrs = ' width="%s" height="%s" style="width:%spx;height:auto;aspect-ratio:%s/%s;"' % (width, height, width, width, height)
    return '<img src="%s" alt="%s"%s />' % (html.escape(str(src or ""), quote=True), html.escape(str(alt or ""), quote=True), size_attrs)


def _hidden_brand_image_reason(asset, container=None, *, formula_preview=False):
    """Occurrence-level detection; never blacklist a shared image hash."""
    if formula_preview or asset.get("asset_type") != "image":
        return None
    width, height = asset.get("display_width"), asset.get("display_height")
    if not width or not height or width <= 0 or height <= 0:
        return None
    # Only collapsed ordinary pictures or micro-sized explicit branding.
    if max(width, height) <= 3:
        return "collapsed_image"
    metadata = [str(asset.get("file_name", ""))]
    for node in container.iter() if container is not None else []:
        if _local_name(node) in ("docPr", "cNvPr", "shape", "imagedata"):
            metadata.extend(str(node.attrib.get(key, "")) for key in ("name", "descr", "title", "alt"))
    branding = re.search(r"logo|watermark|网站(?:标识|标志)|水印|组卷网|学科网|zxxk|zujuan|www\.[a-z0-9.-]+|[a-z0-9-]+\.(?:com|cn|net)\b", " ".join(metadata), re.I)
    return "tiny_branding_image" if branding and max(width, height) <= 24 and min(width, height) <= 12 else None


def _word_toggle_enabled(run, property_name, ns):
    node = run.find("./w:rPr/w:%s" % property_name, ns)
    if node is None:
        return False
    value = node.attrib.get("{%s}val" % ns["w"], "true")
    return str(value).strip().lower() not in ("0", "false", "off", "no")


def _paragraph_text_with_markup(paragraph, ns, archive=None, rels=None, has_ole_object=False, inline_assets=None):
    parts = []
    inline_assets = inline_assets if inline_assets is not None else []

    def has_symbol_font(run):
        fonts = run.findall("./w:rPr/w:rFonts", ns)
        for font in fonts:
            values = [
                font.attrib.get("{%s}%s" % (ns.get("w", ""), key), "")
                for key in ("ascii", "hAnsi", "eastAsia", "cs")
            ]
            if any(str(value).lower() == "symbol" for value in values):
                return True
        return False

    def direct_text_outside_graphics(run, tag_name):
        try:
            safe_run = ET.fromstring(_xml_bytes(run))
        except Exception:
            safe_run = run

        def remove_graphic_children(node):
            for child in list(node):
                if _local_name(child) in ("drawing", "pict", "object", "oMath", "oMathPara"):
                    node.remove(child)
                else:
                    remove_graphic_children(child)

        remove_graphic_children(safe_run)
        values = []
        for node in safe_run.iter():
            local = _local_name(node)
            if local == tag_name:
                values.append(node.text or "")
            elif local == "tab":
                values.append("\t")
            elif local == "br":
                br_type = node.attrib.get("{%s}type" % ns.get("w", ""))
                values.append("\f" if br_type == "page" else "\n")
        return "".join(values)

    for child in list(paragraph):
        tag = child.tag.rsplit("}", 1)[-1]
        if tag == "r":
            if archive is not None and all(key in ns for key in ("a", "v", "r")):
                for blip in child.findall(".//a:blip", ns):
                    rid = blip.attrib.get("{%s}embed" % ns.get("r", "")) or blip.attrib.get("{%s}link" % ns.get("r", ""))
                    asset = _asset_from_run_rel(archive, rels, rid, has_ole_object)
                    if asset:
                        asset.update(_display_size_from_container(child, ns))
                        inline_assets.append(asset)
                        parts.append(_image_tag(asset))
                for image in child.findall(".//v:imagedata", ns):
                    rid = image.attrib.get("{%s}id" % ns.get("r", ""))
                    asset = _asset_from_run_rel(archive, rels, rid, has_ole_object)
                    if asset:
                        asset.update(_display_size_from_container(child, ns))
                        inline_assets.append(asset)
                        parts.append(_image_tag(asset))
            for math_node in child.findall(".//m:oMath", ns) + child.findall(".//m:oMathPara", ns):
                math_latex = _math_latex(math_node).strip()
                if math_latex:
                    parts.append(_legacy_latex_span(math_latex))
            text = direct_text_outside_graphics(child, "t")
            if not text:
                continue
            if has_symbol_font(child):
                text = text.translate(SYMBOL_FONT_MAP)
            vert = child.find("./w:rPr/w:vertAlign", ns)
            val = vert.attrib.get("{%s}val" % ns["w"]) if vert is not None else ""
            italic = _word_toggle_enabled(child, "i", ns)
            bold = _word_toggle_enabled(child, "b", ns)
            underline = _word_toggle_enabled(child, "u", ns)
            if val == "subscript":
                script_text = "<i>%s</i>" % text if italic else visible_space_text(text)
                parts.append("<sub>%s</sub>" % script_text)
            elif val == "superscript":
                script_text = "<i>%s</i>" % text if italic else visible_space_text(text)
                parts.append("<sup>%s</sup>" % script_text)
            elif italic:
                parts.append("<i>%s</i>" % text)
            elif bold:
                parts.append("<strong>%s</strong>" % text)
            elif underline and not text.strip():
                parts.append("_" * max(4, len(text)))
            else:
                parts.append(visible_space_text(text))
        elif tag in ("oMath", "oMathPara"):
            math_latex = _math_latex(child).strip()
            if math_latex:
                parts.append(_legacy_latex_span(math_latex))
    text = clean_word_text(normalize_physics_markup("".join(parts)))
    text = re.sub(r"(<img\b[^>]*\/>)\s*(?=(?:[\(\uff08]\d+[\)\uff09]|[\u2460-\u2469]))", r"\n\1\n", text)
    return text


def _table_text_with_markup(table, ns, archive=None, rels=None, inline_assets=None):
    inline_assets = inline_assets if inline_assets is not None else []
    rows = []
    for tr in table.findall("./w:tr", ns):
        cells = []
        for tc in tr.findall("./w:tc", ns):
            parts = []
            for child in list(tc):
                tag = _local_name(child)
                if tag == "p":
                    text = _paragraph_text_with_markup(child, ns, archive, rels, bool(child.findall(".//o:OLEObject", ns)), inline_assets)
                    if text:
                        parts.append(text)
                elif tag == "tbl":
                    nested = _table_text_with_markup(child, ns, archive, rels, inline_assets)
                    if nested:
                        parts.append(nested)
            cells.append("<td>%s</td>" % "<br />".join(parts))
        if cells:
            rows.append("<tr>%s</tr>" % "".join(cells))
    return '<table class="question-table">%s</table>' % "".join(rows) if rows else ""


def _rels_for_document(archive):
    return _rels_for_part(archive, "word/_rels/document.xml.rels")


def _asset_from_part(archive, part_name, asset_type, rel_id=None, rel_type=None):
    if not part_name or part_name not in archive.namelist():
        return None
    data = archive.read(part_name)
    mime = mimetypes.guess_type(part_name)[0] or "application/octet-stream"
    original_file_name = os.path.basename(part_name)
    converted = _convert_windows_metafile_to_png(data, original_file_name)
    if converted:
        data = converted
        mime = "image/png"
        file_name = re.sub(r"\.(?:emf|wmf)$", ".png", original_file_name, flags=re.I)
    else:
        file_name = original_file_name
    digest = hashlib.sha256(data).hexdigest()
    asset = {
        "asset_type": asset_type,
        "file_name": file_name,
        "mime_type": mime,
        "size_bytes": len(data),
        "content_hash": digest,
        "rel_id": rel_id or "",
        "rel_type": rel_type or "",
        "source_part": part_name,
        "data_url": "data:%s;base64,%s" % (mime, base64.b64encode(data).decode("ascii")),
    }
    if converted:
        asset["original_file_name"] = original_file_name
        asset["original_mime_type"] = mimetypes.guess_type(part_name)[0] or "application/octet-stream"
    return asset


def _convert_windows_metafile_to_png(data, file_name):
    if not re.search(r"\.(?:emf|wmf)$", file_name or "", re.I):
        return None
    if os.name != "nt":
        return convert_wmf_to_png(data, file_name)

    def ps_quote(value):
        return "'" + value.replace("'", "''") + "'"

    suffix = os.path.splitext(file_name)[1].lower() or ".emf"
    src_path = ""
    out_path = ""
    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as src_file:
            src_file.write(data)
            src_path = src_file.name
        out_path = src_path + ".png"
        script = """
Add-Type -AssemblyName System.Drawing
$src = %s
$out = %s
$meta = [System.Drawing.Imaging.Metafile]::new($src)
$w = [Math]::Max(1, [Math]::Round($meta.Width))
$h = [Math]::Max(1, [Math]::Round($meta.Height))
$bmp = [System.Drawing.Bitmap]::new($w, $h)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.Clear([System.Drawing.Color]::Transparent)
$g.DrawImage($meta, 0, 0, $w, $h)
$bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose()
$bmp.Dispose()
$meta.Dispose()
""" % (ps_quote(src_path), ps_quote(out_path))
        result = subprocess.run(
            ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=20,
        )
        if result.returncode == 0 and os.path.exists(out_path) and os.path.getsize(out_path) > 0:
            with open(out_path, "rb") as output:
                return output.read()
    except Exception:
        return None
    finally:
        for path in (src_path, out_path):
            if path:
                try:
                    os.remove(path)
                except Exception:
                    pass
    return None


def read_docx_rich_paragraphs(file_path):
    ns = {
        "w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
        "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
        "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
        "v": "urn:schemas-microsoft-com:vml",
        "wp": "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
        "o": "urn:schemas-microsoft-com:office:office",
        "m": "http://schemas.openxmlformats.org/officeDocument/2006/math",
    }
    rows = []
    try:
        canonical_rows = import_part_formulas(file_path, "word/document.xml")
        with zipfile.ZipFile(file_path, "r") as archive:
            if "word/document.xml" not in archive.namelist():
                return []
            rels = _rels_for_document(archive)
            root = ET.fromstring(archive.read("word/document.xml"))
            for paragraph_index, paragraph in enumerate(root.findall(".//w:p", ns)):
                assets = []
                formulas = list(canonical_rows[paragraph_index].formulas) if paragraph_index < len(canonical_rows) else []

                has_ole_object = bool(paragraph.findall(".//o:OLEObject", ns))
                inline_assets = []
                paragraph_text = _paragraph_text_with_markup(paragraph, ns, archive, rels, has_ole_object, inline_assets)
                paragraph_text = _ensure_formula_markup(paragraph_text, formulas)
                assets.extend(inline_assets)

                for blip in paragraph.findall(".//a:blip", ns):
                    rid = blip.attrib.get("{%s}embed" % ns["r"]) or blip.attrib.get("{%s}link" % ns["r"])
                    rel = rels.get(rid or "")
                    asset = _asset_from_part(archive, rel.get("target") if rel else "", "formula_preview" if has_ole_object else "image", rid, rel.get("type") if rel else "")
                    if asset and asset.get("content_hash") not in {item.get("content_hash") for item in assets}:
                        asset.update(_display_size_from_container(paragraph, ns))
                        assets.append(asset)

                for image in paragraph.findall(".//v:imagedata", ns):
                    rid = image.attrib.get("{%s}id" % ns["r"])
                    rel = rels.get(rid or "")
                    asset = _asset_from_part(archive, rel.get("target") if rel else "", "formula_preview" if has_ole_object else "image", rid, rel.get("type") if rel else "")
                    if asset and asset.get("content_hash") not in {item.get("content_hash") for item in assets}:
                        asset.update(_display_size_from_container(paragraph, ns))
                        assets.append(asset)

                for obj in paragraph.findall(".//o:OLEObject", ns):
                    rid = obj.attrib.get("{%s}id" % ns["r"])
                    prog_id = obj.attrib.get("ProgID") or obj.attrib.get("Type") or "OLEObject"
                    rel = rels.get(rid or "")
                    asset = _asset_from_part(archive, rel.get("target") if rel else "", "formula_ole", rid, rel.get("type") if rel else "")
                    if asset:
                        asset["prog_id"] = prog_id
                        assets.append(asset)

                rows.append({
                    "text": paragraph_text,
                    "assets": assets,
                    "formulas": formulas,
                })
    except Exception:
        return []
    return rows


def read_docx_rich_blocks(file_path):
    ns = {
        "w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
        "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
        "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
        "v": "urn:schemas-microsoft-com:vml",
        "wp": "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
        "o": "urn:schemas-microsoft-com:office:office",
        "m": "http://schemas.openxmlformats.org/officeDocument/2006/math",
    }
    try:
        canonical_rows = import_part_formulas(file_path, "word/document.xml")
        with zipfile.ZipFile(file_path, "r") as archive:
            if "word/document.xml" not in archive.namelist():
                return []
            rels = _rels_for_document(archive)
            root = ET.fromstring(archive.read("word/document.xml"))
            body = root.find(".//w:body", ns)
            if body is None:
                return []
            rows = []
            paragraph_cursor = 0
            for child in list(body):
                tag = _local_name(child)
                if tag == "p":
                    inline_assets = []
                    text = _paragraph_text_with_markup(child, ns, archive, rels, bool(child.findall(".//o:OLEObject", ns)), inline_assets)
                    formulas = list(canonical_rows[paragraph_cursor].formulas) if paragraph_cursor < len(canonical_rows) else []
                    text = _ensure_formula_markup(text, formulas)
                    rows.append({"text": text, "assets": inline_assets, "formulas": formulas, "block_type": "paragraph"})
                    paragraph_cursor += 1
                elif tag == "tbl":
                    inline_assets = []
                    text = _table_text_with_markup(child, ns, archive, rels, inline_assets)
                    paragraph_count = len(child.findall(".//w:p", ns))
                    formulas = []
                    for offset in range(paragraph_count):
                        row_index = paragraph_cursor + offset
                        if row_index < len(canonical_rows):
                            formulas.extend(canonical_rows[row_index].formulas)
                    text = _ensure_formula_markup(text, formulas)
                    if text:
                        rows.append({"text": text, "assets": inline_assets, "formulas": formulas, "block_type": "table"})
                    paragraph_cursor += paragraph_count
            return rows
    except Exception:
        return []


def _styled_token_text(token):
    value = html.escape(token.text or "")
    if not value:
        return ""
    if token.style.vert_align == "subscript":
        value = "<sub>%s</sub>" % value
    elif token.style.vert_align == "superscript":
        value = "<sup>%s</sup>" % value
    if token.style.italic:
        value = "<i>%s</i>" % value
    if token.style.bold:
        value = "<strong>%s</strong>" % value
    if token.style.underline:
        value = "<u>%s</u>" % value
    return value


def _positive_table_span(value):
    try:
        return min(1000, max(1, int(value or 1)))
    except (TypeError, ValueError):
        return 1


def _table_from_token_rows(table, token_rows, cursor):
    """Reassemble table structure without reparsing or rasterizing cell tokens."""
    ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
    value_key = "{%s}val" % ns["w"]
    rendered_rows, assets, formulas, removed_images = [], [], [], []
    active_merges = {}
    start = cursor
    for tr in table.findall("./w:tr", ns):
        cells, column = [], 0
        next_merges = {}
        for tc in tr.findall("./w:tc", ns):
            span_node = tc.find("./w:tcPr/w:gridSpan", ns)
            span = _positive_table_span(span_node.get(value_key) if span_node is not None else None)
            parts = []
            for child in tc:
                if _local_name(child) == "p":
                    rich = token_rows[cursor]
                    cursor += 1
                    parts.append("<p>%s</p>" % rich.get("text", ""))
                    assets.extend(rich.get("assets", []))
                    formulas.extend(rich.get("formulas", []))
                    removed_images.extend(rich.get("removed_images", []))
                elif _local_name(child) == "tbl":
                    nested, cursor = _table_from_token_rows(child, token_rows, cursor)
                    parts.append(nested["text"])
                    assets.extend(nested["assets"])
                    formulas.extend(nested["formulas"])
                    removed_images.extend(nested.get("removed_images", []))
            cell = {"parts": parts, "colspan": span, "rowspan": 1}
            merge = tc.find("./w:tcPr/w:vMerge", ns)
            prior = active_merges.get(column)
            if merge is not None and merge.get(value_key) != "restart" and prior is not None and prior["colspan"] == span:
                prior["rowspan"] += 1
                prior["parts"].extend(part for part in parts if part != "<p></p>")
                next_merges[column] = prior
            else:
                cells.append(cell)
                if merge is not None:
                    next_merges[column] = cell
            column += span
        rendered_rows.append(cells)
        active_merges = next_merges
    markup = '<table class="question-table">' + ''.join('<tr>' + ''.join(
        '<td colspan="%d" rowspan="%d">%s</td>' % (cell["colspan"], cell["rowspan"], ''.join(cell["parts"]))
        for cell in row) + '</tr>' for row in rendered_rows) + '</table>'
    return {"text": markup, "assets": assets, "formulas": formulas, "removed_images": removed_images, "block_type": "table",
            "source": {"part_name": "word/document.xml", "paragraph_index": start}}, cursor


def _collapse_token_tables(file_path, token_rows):
    with zipfile.ZipFile(file_path, "r") as archive:
        root = ET.fromstring(archive.read("word/document.xml"))
    ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
    body = root.find("./w:body", ns)
    result, cursor = [], 0
    for child in list(body) if body is not None else []:
        if _local_name(child) == "p":
            result.append(token_rows[cursor])
            cursor += 1
        elif _local_name(child) == "tbl":
            rich, cursor = _table_from_token_rows(child, token_rows, cursor)
            result.append(rich)
    return result


def read_docx_token_rich_blocks(file_path, part_name="word/document.xml", *, collapse_tables=False):
    """Build the only rich block stream directly from ordered Word tokens."""
    paragraphs = read_word_part(file_path, part_name)
    imported = import_part_formulas(file_path, part_name)
    formula_rows = {row.paragraph_index: list(row.formulas) for row in imported}
    rows = []
    with zipfile.ZipFile(file_path, "r") as archive:
        for paragraph in paragraphs:
            formulas = formula_rows.get(paragraph.paragraph_index, [])
            converted_previews = {
                item["source"]["preview_ref"] for item in formulas
                if item.get("conversion_status") == "complete" and item.get("canonical_latex")
                and (item.get("source") or {}).get("preview_ref")
            }
            formula_by_index = {(item.get("source") or {}).get("content_index"): item for item in formulas}
            protected_previews = {(item.get("source") or {}).get("preview_ref") for item in formulas}
            parts = []
            assets = []
            removed_images = []
            field_depth = 0
            for token in paragraph.tokens:
                formula = formula_by_index.get(token.source.content_index)
                if formula and token.kind == 'image' and (formula.get('conversion_status') != 'complete' or not formula.get('canonical_latex')):
                    formula = None  # Preserve the image; its formula metadata still requires review.
                if formula:
                    parts.append(_formula_span(formula))
                    if token.kind == "ole" and token.target:
                        asset = _asset_from_part(archive, token.target, "formula_ole", token.rel_id, token.rel_type)
                        if asset:
                            asset["prog_id"] = token.prog_id or "OLEObject"
                            assets.append(asset)
                    if token.kind == "field_begin":
                        field_depth = 1
                    continue
                if field_depth:
                    if token.kind == "field_begin":
                        field_depth += 1
                    elif token.kind == "field_end":
                        field_depth -= 1
                    continue
                if token.kind == "text":
                    parts.append(_styled_token_text(token))
                elif token.kind == "break":
                    parts.append("<br />")
                elif token.kind == "drawing_group":
                    asset = drawing_asset(token.xml)
                    assets.append(asset)
                    parts.append(_image_tag(asset))
                elif token.kind == "image" and token.target:
                    asset = _asset_from_part(archive, token.target, "image", token.rel_id, token.rel_type)
                    if asset:
                        container = ET.fromstring(token.xml) if token.xml else None
                        if token.xml:
                            asset.update(_display_size_from_container(container, {
                                "wp": "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
                                "v": "urn:schemas-microsoft-com:vml",
                            }))
                        reason = _hidden_brand_image_reason(asset, container, formula_preview=token.target in protected_previews)
                        if reason:
                            removed_images.append({"reason": reason, "source_part": token.target, "content_hash": asset["content_hash"], "display_width": asset["display_width"], "display_height": asset["display_height"], "paragraph_index": paragraph.paragraph_index, "content_index": token.source.content_index})
                            continue
                        assets.append(asset)
                        if token.target not in converted_previews:
                            parts.append(_image_tag(asset))
                elif token.kind == "ole" and token.target:
                    asset = _asset_from_part(archive, token.target, "formula_ole", token.rel_id, token.rel_type)
                    if asset:
                        asset["prog_id"] = token.prog_id or "OLEObject"
                        assets.append(asset)
            source = paragraph.tokens[0].source if paragraph.tokens else None
            rows.append({
                "text": clean_word_text(normalize_physics_markup("".join(parts))),
                "assets": assets,
                "formulas": formulas,
                "removed_images": removed_images,
                "block_type": "table_cell_paragraph" if source and source.table_row is not None else "paragraph",
                "source": {
                    "part_name": part_name,
                    "paragraph_index": paragraph.paragraph_index,
                    "comment_id": paragraph.comment_id,
                    "table_row": source.table_row if source else None,
                    "table_cell": source.table_cell if source else None,
                    "cell_paragraph": source.cell_paragraph if source else None,
                },
            })
    return _collapse_token_tables(file_path, rows) if collapse_tables and part_name == "word/document.xml" else rows


def attach_rich_content(question, rich):
    if not question or not rich:
        return
    question.setdefault("assets", [])
    question.setdefault("formulas", [])
    for asset in rich.get("assets", []):
        if asset and asset.get("content_hash") not in {item.get("content_hash") for item in question["assets"]}:
            question["assets"].append(asset)
    for formula in rich.get("formulas", []):
        if formula.get("format") == "field_code":
            continue
        if formula and formula not in question["formulas"]:
            question["formulas"].append(formula)
    question["has_image"] = any(asset.get("asset_type") == "image" for asset in question["assets"])
    question["has_formula"] = bool(question["formulas"]) or any(str(asset.get("asset_type", "")).startswith("formula_") for asset in question["assets"])


def _question_rich_text(question):
    parts = [
        question.get("stem", ""),
        question.get("content", ""),
        question.get("answer", ""),
        question.get("analysis", ""),
        question.get("explanation", ""),
    ]
    for option in question.get("options", []) or []:
        if isinstance(option, dict):
            parts.extend([option.get("content", ""), option.get("text", "")])
        else:
            parts.append(str(option))
    for sub_question in question.get("sub_questions", []) or []:
        if isinstance(sub_question, dict):
            parts.extend([sub_question.get("title", ""), sub_question.get("content", ""), sub_question.get("answer", "")])
    return "\n".join(str(part or "") for part in parts)


def _image_display_dimension(value):
    try:
        number = float(value)
        return number if 0 < number <= 10000 else None
    except (TypeError, ValueError):
        return None


class _TipTapHtmlParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.blocks = []
        self.frames = [("doc", self.blocks)]
        self.marks = []

    @property
    def current(self):
        content = self.frames[-1][1]
        if not content or content[-1].get("type") != "paragraph":
            content.append({"type": "paragraph", "content": []})
        return content[-1]["content"]

    def new_paragraph(self):
        if self.current:
            self.frames[-1][1].append({"type": "paragraph", "content": []})

    def append_text(self, value):
        chunks = str(value or "").split("\n")
        for index, chunk in enumerate(chunks):
            if chunk:
                node = {"type": "text", "text": chunk}
                if self.marks:
                    node["marks"] = [dict(mark) for mark in self.marks]
                if self.current and self.current[-1].get("type") == "text" and self.current[-1].get("marks") == node.get("marks"):
                    self.current[-1]["text"] += chunk
                else:
                    self.current.append(node)
            if index < len(chunks) - 1:
                self.new_paragraph()

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        tag = tag.lower()
        node_types = {"table": "table", "tr": "tableRow", "td": "tableCell", "th": "tableHeader"}
        if tag in node_types:
            content = self.frames[-1][1]
            if content and content[-1] == {"type": "paragraph", "content": []}:
                content.pop()
            node = {"type": node_types[tag], "content": []}
            if tag in ("td", "th"):
                node["attrs"] = {name: _positive_table_span(values.get(name)) for name in ("colspan", "rowspan")}
            content.append(node)
            self.frames.append((tag, node["content"]))
            return
        if tag == "span" and (values.get("data-formula-id") or values.get("data-latex")):
            self.current.append({"type": "formula", "attrs": {"id": values.get("data-formula-id") or "formula-%s" % uuid.uuid4().hex[:12], "canonicalLatex": values.get("data-latex") or None, "displayMode": "inline", "sourceRef": values.get("data-source-ref") or None, "conversionStatus": values.get("data-conversion-status") or "complete", "sourceFormat": values.get("data-source-format") or "unknown", "previewRef": values.get("data-preview-ref") or None}})
            return
        if tag == "img" and values.get("src"):
            self.current.append({"type": "image", "attrs": {"src": values["src"], "assetKey": values["src"].split("://", 1)[-1] if values["src"].startswith("question-asset://") else None, "alt": values.get("alt", ""), "width": _image_display_dimension(values.get("width")), "height": _image_display_dimension(values.get("height")), "align": "center"}})
            return
        if tag == "br":
            self.new_paragraph()
            return
        mark_types = {"strong": "bold", "b": "bold", "i": "italic", "em": "italic", "u": "underline", "sub": "subscript", "sup": "superscript"}
        if tag in mark_types:
            self.marks.append({"type": mark_types[tag]})

    def handle_endtag(self, tag):
        tag = tag.lower()
        if tag in ("table", "tr", "td", "th"):
            if tag in ("td", "th") and self.frames[-1][0] == tag:
                blocks = self.frames[-1][1]
                while len(blocks) > 1 and blocks[-1].get("type") == "paragraph" and not blocks[-1].get("content"):
                    blocks.pop()
            if tag in ("td", "th") and self.frames[-1][0] == tag and not self.frames[-1][1]:
                self.current  # Empty cells must remain in their original column.
            for index in range(len(self.frames) - 1, 0, -1):
                if self.frames[index][0] == tag:
                    del self.frames[index:]
                    break
            return
        if tag in ("p", "div"):
            self.new_paragraph()
        mark_types = {"strong": "bold", "b": "bold", "i": "italic", "em": "italic", "u": "underline", "sub": "subscript", "sup": "superscript"}
        mark_type = mark_types.get(tag)
        if mark_type:
            for index in range(len(self.marks) - 1, -1, -1):
                if self.marks[index].get("type") == mark_type:
                    self.marks.pop(index)
                    break

    def handle_data(self, data):
        if self.frames[-1][0] in ("table", "tr") and not data.strip():
            return
        self.append_text(data)

    def document(self):
        return {"type": "doc", "content": [node for node in self.blocks if node.get("type") != "paragraph" or node.get("content")]}


def html_to_rich_document(value):
    parser = _TipTapHtmlParser()
    parser.feed(str(value or ""))
    return parser.document()


def build_question_rich_content(question):
    formulas = question.get("formulas", []) or []
    body_formulas = [item for item in formulas if "comments" not in str((item.get("source") or {}).get("part_name", ""))]
    comment_formulas = [item for item in formulas if "comments" in str((item.get("source") or {}).get("part_name", ""))]
    field_values = [question.get("stem", ""), question.get("answer", ""), question.get("analysis") or question.get("explanation") or ""]
    for option in question.get("options", []) or []:
        field_values.append((option.get("content") or option.get("text") or "") if isinstance(option, dict) else str(option))
    for item in question.get("sub_questions", []) or []:
        field_values.extend([item.get("content", ""), item.get("answer", "")])
    placed_ids = set().union(*(_formula_ids_in_markup(value) for value in field_values)) if field_values else set()
    stem = _ensure_formula_markup(question.get("stem", ""), [item for item in body_formulas if item.get("id") not in placed_ids])
    answer = _ensure_formula_markup(question.get("answer", ""), [item for item in comment_formulas if item.get("id") not in placed_ids])
    options = []
    # Only mark choices when the entire answer is a set of actual option
    # labels. Never guess from an explanation or a physical quantity.
    raw_options = question.get("options") or []
    labels = [o.get("label") for o in raw_options if isinstance(o, dict)]
    key = str(question.get("answer") or "").strip()
    if (len(labels) == len(raw_options) == len(set(labels)) and len(labels) >= 2
            and re.fullmatch(r"[A-G]+", key) and set(key).issubset(labels)
            and len(set(key)) == len(key) and not any(o.get("is_correct") or o.get("isCorrect") for o in raw_options)):
        for option in raw_options:
            option["is_correct"] = option["label"] in key
    for index, option in enumerate(question.get("options", []) or []):
        if isinstance(option, dict):
            label = option.get("label") or chr(65 + index)
            content = option.get("content") or option.get("text") or ""
            correct = bool(option.get("is_correct") or option.get("isCorrect"))
        else:
            label, content, correct = chr(65 + index), str(option), False
        options.append({"id": "option-%s" % uuid.uuid4().hex[:12], "label": label, "isCorrect": correct, "content": html_to_rich_document(content)})
    sub_questions = []
    for index, item in enumerate(question.get("sub_questions", []) or []):
        sub_questions.append({"id": item.get("id") or "sub-%s" % uuid.uuid4().hex[:12], "label": item.get("label") or item.get("title") or "(%s)" % (index + 1), "content": html_to_rich_document(item.get("content", "")), "answer": html_to_rich_document(item.get("answer", ""))})
    return {"version": 1, "type": "question-document", "sections": {"stem": html_to_rich_document(stem), "options": options, "subQuestions": sub_questions, "answer": html_to_rich_document(answer), "analysis": html_to_rich_document(question.get("analysis") or question.get("explanation") or "")}}


def annotate_format_warnings(question):
    rich_text = _question_rich_text(question)
    if not rich_text:
        return
    review_text = re.sub(r'<span class="legacy-latex"[^>]*></span>', "", rich_text, flags=re.I)
    review_text = re.sub(r"<img\b[^>]*>", "", review_text, flags=re.I)
    warnings = []
    italic_unit_re = re.compile(
        r"(?<=\d)(?P<gap>\s*)<i>(?P<unit>%s)</i>(?![A-Za-zα-ωΑ-Ω])"
        % "|".join(re.escape(token) for token in _unit_tokens()),
    )
    for match in italic_unit_re.finditer(review_text):
        unit = match.group("unit")
        # Unit symbols are case-sensitive. A bare product such as 2m may
        # contain a quantity variable; never match only a variable prefix.
        if len(unit) == 1 and not match.group("gap"):
            continue
        message = "数值后的“%s”疑似单位且使用斜体，请确认语义；若为单位应使用正体" % unit
        if message not in warnings:
            warnings.append(message)

    plain_quantity_re = re.compile(r"(?<![A-Za-z>])([A-Za-zα-ωΑ-Ω])\s*=")
    for match in plain_quantity_re.finditer(review_text):
        symbol = match.group(1)
        message = "原文等号左侧的物理量“%s”使用正体，规范建议使用斜体，请人工校准" % symbol
        if message not in warnings:
            warnings.append(message)

    if warnings:
        question["format_warnings"] = warnings


def attach_referenced_assets_from_rich_rows(questions, rich_rows):
    if not questions or not rich_rows:
        return
    assets_by_key = {}
    for row in rich_rows:
        for asset in row.get("assets", []) or []:
            if not asset:
                continue
            for key in (asset.get("content_hash"), asset.get("id"), asset.get("file_name")):
                if key:
                    assets_by_key[str(key)] = asset
    if not assets_by_key:
        return
    for question in questions:
        text = _question_rich_text(question)
        refs = []
        seen_refs = set()

        def add_ref(value):
            reference = str(value or "")
            if reference and reference not in seen_refs:
                seen_refs.add(reference)
                refs.append(reference)

        for reference in re.findall(r"question-asset://([A-Za-z0-9_-]+)", text):
            add_ref(reference)
        for img_match in re.finditer(r"<img\b[^>]*\b(?:alt|src)=[\"']([^\"']+)[\"'][^>]*>", text, flags=re.I):
            value = img_match.group(1)
            if value.startswith("question-asset://"):
                add_ref(value.split("question-asset://", 1)[1])
            elif value:
                add_ref(value)
        if not refs:
            continue
        question.setdefault("assets", [])
        existing = {item.get("content_hash") for item in question["assets"] if item}
        for ref in refs:
            asset = assets_by_key.get(ref)
            if asset and asset.get("content_hash") not in existing:
                question["assets"].append(asset)
                existing.add(asset.get("content_hash"))
        question["has_image"] = any(asset.get("asset_type") == "image" for asset in question["assets"])


def extract_numbered_items_from_xml(file_path, definitions, comments, counters, comment_formulas=None):
    namespace = {
        "w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
        "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
        "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
        "v": "urn:schemas-microsoft-com:vml",
        "wp": "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
        "o": "urn:schemas-microsoft-com:office:office",
        "m": "http://schemas.openxmlformats.org/officeDocument/2006/math",
    }
    try:
        token_rows = read_docx_token_rich_blocks(file_path)
        comment_token_rows = read_docx_token_rich_blocks(file_path, "word/comments.xml")
        comment_rich = {}
        for row in comment_token_rows:
            comment_id = (row.get("source") or {}).get("comment_id")
            if comment_id is not None:
                comment_rich.setdefault(str(comment_id), []).append(row)
        comment_formulas = comment_formulas or {}
        with zipfile.ZipFile(file_path, "r") as archive:
            if "word/document.xml" not in archive.namelist():
                return []
            rels = _rels_for_document(archive)
            root = ET.fromstring(archive.read("word/document.xml"))
            style_names = read_style_names_from_archive(archive)
            items = []
            paragraph_cursor = 0
            body = root.find(".//w:body", namespace)
            if body is None:
                return []
            for child in list(body):
                if _local_name(child) == "tbl":
                    rich, paragraph_cursor = _table_from_token_rows(child, token_rows, paragraph_cursor)
                    items.append({"text": rich["text"], "number_label": "", "number_kind": "",
                                  "comments": [], "rich": rich, "is_heading": False})
                    continue
                if _local_name(child) != "p":
                    continue
                paragraph = child
                rich = token_rows[paragraph_cursor] if paragraph_cursor < len(token_rows) else {"text": "", "assets": [], "formulas": []}
                text = rich.get("text", "")
                formulas = list(rich.get("formulas", []))
                paragraph_cursor += 1
                refs = []
                for node in paragraph.findall(".//w:commentReference", namespace) + paragraph.findall(".//w:commentRangeStart", namespace) + paragraph.findall(".//w:commentRangeEnd", namespace):
                    comment_id = node.attrib.get(f"{{{namespace['w']}}}id")
                    if comment_id and comment_id not in refs:
                        refs.append(comment_id)
                num_pr = paragraph.find("./w:pPr/w:numPr", namespace)
                number_label = ""
                number_kind = ""
                if num_pr is not None:
                    num_id_node = num_pr.find("w:numId", namespace)
                    ilvl_node = num_pr.find("w:ilvl", namespace)
                    num_id = num_id_node.attrib.get(f"{{{namespace['w']}}}val") if num_id_node is not None else None
                    ilvl = ilvl_node.attrib.get(f"{{{namespace['w']}}}val") if ilvl_node is not None else "0"
                    level = definitions.get(num_id, {}).get(ilvl, {}) if num_id else {}
                    lvl_text = level.get("text", "")
                    if level.get("format") == "decimal" and "%1" in lvl_text and ilvl == "0":
                        key = (num_id, ilvl)
                        counters[key] = counters.get(key, level.get("start", 1) - 1) + 1
                        number_label = lvl_text.replace("%1", str(counters[key]))
                        if lvl_text.startswith("例"):
                            number_kind = "example"
                        elif lvl_text in ("%1", "%1.", "%1．"):
                            number_kind = "practice"
                p_style = paragraph.find("./w:pPr/w:pStyle", namespace)
                style_val = p_style.attrib.get(f"{{{namespace['w']}}}val", "") if p_style is not None else ""
                style_name = style_names.get(style_val, "")
                paragraph_comments = []
                for comment_id in refs:
                    rich_comments = comment_rich.get(str(comment_id), [])
                    if rich_comments:
                        paragraph_comments.extend(row.get("text", "") for row in rich_comments if row.get("text"))
                    elif comments.get(comment_id):
                        paragraph_comments.append(comments[comment_id])
                for comment_id in refs:
                    formulas.extend(comment_formulas.get(comment_id, []))
                rich = dict(rich)
                rich["formulas"] = formulas
                items.append({
                    "text": text,
                    "number_label": number_label,
                    "number_kind": number_kind,
                    "comments": paragraph_comments,
                    "rich": rich,
                    "is_heading": bool(re.search(r"heading|title|\u6807\u9898", "%s %s" % (style_val, style_name), re.I)),
                })
            return items
    except Exception:
        return []


def extract_option(text):
    match = OPTION_RE.match(text)
    if match:
        return match.group(1).upper(), match.group(2).strip()
    return None, text


def extract_sub_question(text):
    # A floating figure may be anchored before the first character in
    # the paragraph. Keep it with this subquestion, not the preceding one.
    prefix = re.match(r"^(?:<img\b[^>]*>\s*)+", text, re.I)
    mark = prefix.group() if prefix else ""
    match = SUB_QUESTION_RE.match(text[len(mark):])
    if match:
        if match.group(1):
            return "(%s)" % int(match.group(1)), mark + match.group(3).strip()
        circled = match.group(2)
        return circled, mark + match.group(3).strip()
    return None, text


def extract_meta(text):
    meta = {}
    year = re.search(r"(?:19|20)\d{2}", text)
    if year:
        meta["year"] = year.group(0)
    for grade in ["高一", "高二", "高三", "初一", "初二", "初三"]:
        if grade in text:
            meta["grade"] = grade
            break
    for region in ["全国", "北京", "上海", "天津", "浙江", "江苏", "山东", "广东", "湖北", "湖南", "四川"]:
        if region in text:
            meta["region"] = region
            break
    if "高考" in text:
        meta["exam_type"] = "高考真题"
    elif "模拟" in text or "联考" in text or "适应性" in text:
        meta["exam_type"] = "模拟题"
    elif "期中" in text:
        meta["exam_type"] = "期中考试"
    elif "期末" in text:
        meta["exam_type"] = "期末考试"
    elif "月考" in text:
        meta["exam_type"] = "月考"
    return meta


def extract_types_from_text(text, options=None):
    mapping = {
        "多选": "multi",
        "单选": "single",
        "选择": "single",
        "填空": "fill",
        "实验": "experiment",
        "计算": "calculation",
        "解答": "problem",
        "简答": "short",
        "作图": "drawing",
        "判断": "judge",
    }
    types = [value for key, value in mapping.items() if key in text]
    if not types and options:
        types = ["single"]
    return types or ["fill"]


def answer_letters(answer):
    text = re.sub(r"【.*?】", "", str(answer or "")).upper()
    return re.findall(r"[A-G]", text)


def classify_question(stem, options=None, answer=""):
    letters = answer_letters(answer)
    if options or re.search(r"[（(]\s*[　\s]{2,}[）)]", stem or ""):
        return ["multi" if len(set(letters)) >= 2 else "single"]
    if re.search(r"实验", stem or ""):
        return ["experiment"]
    if re.search(r"解答|计算|综合", stem or ""):
        return ["problem"]
    return extract_types_from_text(stem or "", options)


def split_image_only_options(question):
    options = question.get("options") or []
    if len(options) != 2:
        return
    labels = [str(option.get("label", "")).upper() for option in options]
    if labels != ["A", "C"]:
        return
    next_options = []
    target_labels = [["A", "B"], ["C", "D"]]
    for option, pair_labels in zip(options, target_labels):
        content = option.get("content", "")
        images = re.findall(r"<img\b[^>]*>", content, flags=re.I)
        remainder = re.sub(r"<img\b[^>]*>", "", content, flags=re.I)
        remainder = re.sub(r"[A-G][\.\u3001\uff0e\uff0c\uff1a:;；\s]*", "", remainder, flags=re.I).strip()
        if len(images) != 2 or remainder:
            return
        for label, image in zip(pair_labels, images):
            next_options.append({"label": label, "content": image, "is_correct": False})
    question["options"] = next_options


def split_packed_options(question):
    options = question.get("options") or []
    proposed = []
    changed = False
    for option in options:
        if not isinstance(option, dict):
            proposed.append(option)
            continue
        label = str(option.get("label") or "").strip().upper()
        content = str(option.get("content") or "")
        if not re.fullmatch(r"[A-G]", label) or not content:
            proposed.append(option)
            continue
        tags = []

        def protect_tag(match):
            token = "\ue000%d\ue001" % len(tags)
            tags.append(match.group(0))
            return token

        searchable = re.sub(r"<[^>]+>", protect_tag, content)
        matches = [match for match in re.finditer(r"([A-G])[\.\uff0e]\s*", searchable, flags=re.I)
                   if match.group(1).upper() > label]
        if not matches:
            proposed.append(option)
            continue
        segments = []
        segment_label = label
        start = 0
        for match in matches:
            value = searchable[start:match.start()].strip()
            value = re.sub(r"\ue000(\d+)\ue001", lambda token: tags[int(token.group(1))], value)
            if value:
                segments.append({"label": segment_label, "content": value, "is_correct": bool(option.get("is_correct") or option.get("isCorrect")) if segment_label == label else False})
            segment_label = match.group(1).upper()
            start = match.end()
        value = searchable[start:].strip()
        value = re.sub(r"\ue000(\d+)\ue001", lambda token: tags[int(token.group(1))], value)
        if value:
            segments.append({"label": segment_label, "content": value, "is_correct": bool(option.get("is_correct") or option.get("isCorrect")) if segment_label == label else False})
        if len(segments) > 1:
            proposed.extend(segments)
            changed = True
        else:
            proposed.append(option)
    labels = [str(option.get("label") or "").upper() for option in proposed if isinstance(option, dict)]
    expected = [chr(65 + index) for index in range(len(labels))]
    if changed and len(labels) >= 4 and labels == expected:
        question["options"] = proposed


def recover_inline_first_option(question):
    options = question.get("options") or []
    labels = [str(option.get("label") or "").strip().upper() for option in options if isinstance(option, dict)]
    if len(labels) != len(options) or len(labels) < 2 or labels != [chr(66 + index) for index in range(len(labels))]:
        return
    stem = str(question.get("stem") or "")
    matches = list(re.finditer(r"(?<![A-Za-z])A[\.\uff0e]\s*", stem, flags=re.I))
    if not matches:
        return
    marker = matches[-1]
    content = stem[marker.end():].strip()
    prefix = stem[:marker.start()].strip()
    if not content or not prefix:
        return
    question["stem"] = prefix
    question["options"] = [{"label": "A", "content": content, "is_correct": False}] + options


def normalize_subquestion_image_positions(question):
    stem = question.get("stem", "")
    if not stem or "<img" not in stem:
        return
    sub_re = r"(?:[\(\uff08]\d+[\)\uff09]|[\u2460-\u2469])"
    first_sub = re.search(r"(^|\n)\s*%s" % sub_re, stem)
    if not first_sub:
        return
    moved = []

    def pull_image(match):
        moved.append(match.group(2))
        return "\n" + match.group(3)

    next_stem = re.sub(
        r"(^|\n)\s*(<img\b[^>]*\/>)\s*\n\s*(%s)" % sub_re,
        pull_image,
        stem,
    )
    if not moved:
        return
    first_sub = re.search(r"(^|\n)\s*%s" % sub_re, next_stem)
    if not first_sub:
        question["stem"] = next_stem.strip()
        return
    insert_at = first_sub.start()
    if insert_at == 0:
        line_end = next_stem.find("\n", first_sub.end())
        insert_at = len(next_stem) if line_end < 0 else line_end
    image_block = "\n".join(moved)
    question["stem"] = (next_stem[:insert_at].rstrip() + "\n" + image_block + "\n" + next_stem[insert_at:].lstrip()).strip()


def normalize_leading_image_positions(question):
    stem = question.get("stem", "")
    if not stem or "<img" not in stem:
        return
    inline_match = re.match(r"^\s*((?:<img\b[^>]*>\s*)+)([\s\S]*)$", stem, flags=re.I)
    if inline_match and inline_match.group(2).strip():
        stem = inline_match.group(1).strip() + "\n" + inline_match.group(2).lstrip()
    lines = stem.splitlines()
    leading = []
    while lines and re.match(r"^\s*(?:<img\b[^>]*>\s*)+\s*$", lines[0], flags=re.I):
        leading.append(lines.pop(0).strip())
    if not leading:
        return
    boundary_re = r"^\s*(?:[A-G][\.\uff0e]|[\(\uff08]\d+[\)\uff09]|[\u2460-\u2469])"
    insert_at = next((index for index, line in enumerate(lines) if re.match(boundary_re, line, flags=re.I)), min(len(lines), 1))
    if insert_at == 0 and lines:
        insert_at = 1
    lines[insert_at:insert_at] = leading
    question["stem"] = "\n".join(lines).strip()


def finalize_question_type(question):
    recover_inline_first_option(question)
    split_packed_options(question)
    normalize_leading_image_positions(question)
    normalize_subquestion_image_positions(question)
    annotate_format_warnings(question)
    # A source section is stronger evidence than incidental words in a stem.
    # Keep generic non-choice headings neutral, but never discard an explicit
    # solution/experiment/fill section during the second pass after answers.
    section = normalize_heading_text(question.get("section_title", ""))
    section_type = None
    for label, kind in (("\u89e3\u7b54\u9898", "problem"), ("\u7efc\u5408\u9898", "problem"), ("\u8ba1\u7b97\u9898", "calculation"),
                        ("\u5b9e\u9a8c\u9898", "experiment"), ("\u586b\u7a7a\u9898", "fill"),
                        ("\u591a\u9009\u9898", "multi"), ("\u5355\u9009\u9898", "single")):
        if re.match(r"^(?:[\u4e00\u4e8c\u4e09\u56db\u4e94\u516d\u4e03\u516b\u4e5d\u5341\u767e\d]+[\u3001\uff0e.]?)?" + label + r"(?:$|[\uff08(:\uff1a])", section):
            section_type = kind
            break
    question["question_types"] = [section_type] if section_type else classify_question(question.get("stem", ""), question.get("options", []), question.get("answer", ""))
    return question


def derive_topic_from_filename(file_path):
    base = os.path.splitext(os.path.basename(file_path))[0]
    patterns = [
        r"专题\d+[-：:](.+)$",
        r"实验专题\d+[-：:](.+)$",
        r"解答题专题\d+[-：:](.+)$",
    ]
    for pattern in patterns:
        match = re.search(pattern, base)
        if match:
            return match.group(1).strip()
    return ""


def is_topic_heading(text):
    if not text:
        return False
    generic = ["选择题", "非选择题", "填空题", "实验题", "计算题", "解答题", "答案", "解析", "参考答案"]
    if any(word in text for word in generic):
        return False
    return bool(re.match(r"^(专题\d+|实验专题\d+|解答题专题\d+|[一二三四五六七八九十]+[、.．])", text))


def normalize_heading_text(text):
    text = re.sub(r"<[^>]+>", "", text or "")
    text = text.replace("\u3000", " ")
    text = re.sub(r"\s+", "", text)
    text = re.sub(r"[:：]+$", "", text)
    return text

def is_pure_question_type_title(text):
    text = normalize_heading_text(text)
    return bool(re.match(r"^(?:\d+[\u3001\uff0e\.、]?|[\u4e00\u4e8c\u4e09\u56db\u4e94\u516d\u4e03\u516b\u4e5d\u5341]+[\u3001\uff0e\.、]?)?(\u5355\u9009\u9898|\u591a\u9009\u9898|\u9009\u62e9\u9898|\u5b9e\u9a8c\u9898|\u89e3\u7b54\u9898|\u7efc\u5408\u9898|\u586b\u7a7a\u9898)$", text))


def is_exam_section_heading(text):
    text = normalize_heading_text(text)
    return is_pure_question_type_title(text) or bool(EXAM_SECTION_RE.match(text)) or bool(re.match(r"^\d+[\u3001\uff0e\.\s]*(\u5355\u9009\u9898|\u591a\u9009\u9898|\u9009\u62e9\u9898|\u5b9e\u9a8c\u9898|\u89e3\u7b54\u9898|\u7efc\u5408\u9898|\u586b\u7a7a\u9898)$", text))


def is_section_heading_like(text):
    text = normalize_heading_text(text)
    return bool(re.match(r"^(?:\d+|[\u4e00\u4e8c\u4e09\u56db\u4e94\u516d\u4e03\u516b\u4e5d\u5341]+)[\u3001\uff0e\.]?(?:\u5355\u9009\u9898|\u591a\u9009\u9898|\u9009\u62e9\u9898|\u5b9e\u9a8c\u9898|\u89e3\u7b54\u9898|\u7efc\u5408\u9898|\u586b\u7a7a\u9898)(?:[\uff08(].*)?$", text))


def should_inline_option(question):
    if not question:
        return False
    if question.get("sub_questions"):
        return True
    # A choice stem can discuss an experiment without being an experiment subquestion.
    if re.search(r"[（(]\s*[　\s]{2,}[）)]", str(question.get("stem", ""))):
        return False
    text = "".join([
        str(question.get("stem", "")),
        str(question.get("knowledge_point", "")),
        str(question.get("section_title", "")),
    ])
    return any(token in text for token in ("\u5b9e\u9a8c", "\u89e3\u7b54", "\u7efc\u5408"))


def clean_topic_heading(text):
    text = re.sub(r"^(专题\d+|实验专题\d+|解答题专题\d+)[-：:、.\s]*", "", text).strip()
    text = re.sub(r"^[一二三四五六七八九十]+[、.．]\s*", "", text).strip()
    return text[:80]


def new_question(stem, index=None, knowledge_point=None):
    knowledge_points = [knowledge_point] if knowledge_point else []
    return {
        "id": str(uuid.uuid4()),
        "index": index,
        "stem": stem.strip(),
        "options": [],
        "sub_questions": [],
        "answer": "",
        "analysis": "",
        "knowledge_point": knowledge_point or "",
        "knowledge_points": knowledge_points,
        "question_types": extract_types_from_text(stem),
        "assets": [],
        "formulas": [],
        "has_image": False,
        "has_formula": False,
    }


def append_text(question, text):
    if question["sub_questions"]:
        question["sub_questions"][-1]["content"] += "\n" + text
    else:
        question["stem"] = (question["stem"] + "\n" + text).strip()


def parse_question_block(paragraphs, default_topic=None):
    questions = []
    current = None
    current_topic = default_topic or ""
    for paragraph in paragraphs:
        text = paragraph.strip()
        if not text:
            continue
        if is_section_heading_like(text) or is_pure_question_type_title(text):
            continue
        if is_topic_heading(text):
            topic = clean_topic_heading(text)
            if topic:
                current_topic = topic
            continue
        number, content = extract_question_number(text)
        if number is not None:
            if is_pure_question_type_title(content):
                continue
            if current:
                questions.append(finalize_question_type(current))
            current = new_question(content, len(questions), current_topic)
            continue
        if not current:
            continue
        option, option_content = extract_option(text)
        if option:
            if should_inline_option(current):
                append_text(current, text)
            else:
                current["options"].append({"label": option, "content": option_content, "is_correct": False})
            continue
        sub_label, sub_content = extract_sub_question(text)
        if sub_label:
            current["sub_questions"].append({"title": sub_label, "content": sub_content, "answer": ""})
            continue
        append_text(current, text)
    if current:
        questions.append(finalize_question_type(current))
    return questions


def split_answer_section(paragraphs):
    markers = ("\u53c2\u8003\u7b54\u6848", "\u7b54\u6848\u4e0e\u89e3\u6790", "\u7b54\u6848\u53ca\u89e3\u6790")
    for index, paragraph in enumerate(paragraphs):
        text = paragraph.strip()
        if ANSWER_TITLE_RE.search(text) or any(marker in text for marker in markers):
            return paragraphs[:index], paragraphs[index + 1 :]
    return paragraphs, []

def parse_answers(paragraphs):
    answers = []
    current = None
    for paragraph in paragraphs:
        text = paragraph.strip()
        if not text:
            continue
        number, content = extract_question_number(text)
        if number is not None:
            if current:
                answers.append(current)
            current = {"number": number, "answer": content, "explanation": ""}
            continue
        if current:
            if current["explanation"]:
                current["explanation"] += "\n"
            current["explanation"] += text
    if current:
        answers.append(current)
    return answers


def parse_exam_answer_blocks(paragraphs):
    answers = []
    current = None
    mode = "answer"
    for paragraph in paragraphs:
        text = paragraph.strip()
        if not text:
            continue
        if ANSWER_TITLE_RE.match(text):
            continue
        number, content = extract_question_number(text)
        if number is not None:
            if current:
                answers.append(current)
            current = {"number": number, "answer": "", "explanation": "", "sub_answers": []}
            mode = "answer"
            marker = ANALYSIS_MARK_RE.search(content)
            if marker:
                current["answer"] = content[: marker.start()].strip()
                current["explanation"] = content[marker.end() :].strip()
                mode = "analysis"
            else:
                current["answer"] = content.strip()
            continue
        if not current:
            continue
        sub_label, sub_content = extract_sub_question(text)
        # UTF-8: numbered solution steps stay in analysis, not sub-answers.
        if sub_label and mode != "analysis":
            current["sub_answers"].append({"label": sub_label, "answer": sub_content})
            mode = "subanswer"
            continue
        marker = ANALYSIS_MARK_RE.search(text)
        if marker:
            before = text[: marker.start()].strip()
            after = text[marker.end() :].strip()
            if before:
                current["answer"] = (current["answer"] + "\n" + before).strip()
            if after:
                current["explanation"] = (current["explanation"] + "\n" + after).strip()
            mode = "analysis"
            continue
        if mode == "subanswer" and current["sub_answers"]:
            current["sub_answers"][-1]["answer"] = (current["sub_answers"][-1]["answer"] + "\n" + text).strip()
        elif mode == "answer":
            current["answer"] = (current["answer"] + "\n" + text).strip()
        else:
            current["explanation"] = (current["explanation"] + "\n" + text).strip()
    if current:
        answers.append(current)
    return answers


def parse_exam_question_block(paragraphs):
    questions = []
    current = None
    expected_number = None
    current_section = ""
    for paragraph in paragraphs:
        text = paragraph.strip()
        if not text:
            continue
        if is_exam_section_heading(text):
            if current:
                questions.append(finalize_question_type(current))
                current = None
            expected_number = None
            current_section = text
            continue
        number, content = extract_question_number(text)
        if number is not None and (expected_number is None or number == expected_number):
            if is_pure_question_type_title(content):
                current_section = content
                expected_number = None
                continue
            if current:
                questions.append(finalize_question_type(current))
            current = new_question(content, len(questions), "")
            current["number"] = number
            current["section_title"] = current_section
            expected_number = number + 1
            continue
        if not current:
            continue
        option, option_content = extract_option(text)
        if option:
            if any(word in current_section for word in ("\u5b9e\u9a8c\u9898", "\u89e3\u7b54\u9898", "\u7efc\u5408\u9898")) or current["sub_questions"]:
                append_text(current, text)
            else:
                current["options"].append({"label": option, "content": option_content, "is_correct": False})
            continue
        sub_label, sub_content = extract_sub_question(text)
        if sub_label:
            current["sub_questions"].append({"title": sub_label, "content": sub_content, "answer": ""})
            continue
        append_text(current, text)
    if current:
        questions.append(finalize_question_type(current))
    return questions


def parse_lecture_questions(paragraphs, default_topic=None):
    return parse_question_block(paragraphs, default_topic)


SOURCE_COMMENT_RE = re.compile(r'((?:19|20)\d{2})\s*([\u4e00-\u9fa5ⅠⅡⅢIVXAB]*卷[甲乙丙丁ⅠⅡⅢIVXAB]?)')


def parse_source_from_comment(comments):
    """从批注中解析试题来源信息"""
    if not comments:
        return {}
    for comment in comments:
        comment = comment.strip()
        if not comment:
            continue
        # Pattern: 19XX/20XX + 地区/描述 + 卷 + 可选后缀(I/II/A/B)
        match = SOURCE_COMMENT_RE.search(comment)
        if match:
            year = match.group(1)
            full_name = match.group(2).strip()
            region_match = re.search(
                r'(北京|天津|上海|重庆|河北|山西|辽宁|吉林|黑龙江|江苏|浙江|安徽|福建|江西|山东|河南|湖北|湖南|广东|海南|四川|贵州|云南|陕西|甘肃|青海|内蒙古|广西|西藏|宁夏|新疆|全国|新高考)',
                full_name
            )
            return {
                'year': year,
                'exam_type': '高考真题',
                'paper_name': full_name,
                'region': region_match.group(1) if region_match else '',
                'source': full_name
            }
    return {}


def parse_lecture_numbered_items(items, default_topic=None):
    questions = []
    current = None
    current_topic = default_topic or ""

    def finish_current():
        nonlocal current
        if current:
            comments = [comment for comment in current.pop("_comments", []) if comment]
            if comments and not current.get("answer"):
                current["answer"] = "\n".join(
                    line for comment in comments for line in comment.splitlines()
                    if not SOURCE_COMMENT_RE.fullmatch(line.strip())
                ).strip()
            source_info = parse_source_from_comment(comments)
            if source_info:
                current['source_info'] = source_info
            questions.append(finalize_question_type(current))
            current = None

    for item in items:
        text = item.get("text", "").strip()
        rich = item.get("rich", {})
        number_kind = item.get("number_kind", "")
        is_heading = bool(item.get("is_heading"))
        if not text and not number_kind:
            if current and (rich.get("assets") or rich.get("formulas")):
                attach_rich_content(current, rich)
            continue
        if is_heading and number_kind != "example":
            finish_current()
            topic = clean_topic_heading(text)
            if topic:
                current_topic = topic
            continue
        if text and (is_section_heading_like(text) or is_pure_question_type_title(text)):
            finish_current()
            continue
        if text and is_topic_heading(text):
            finish_current()
            topic = clean_topic_heading(text)
            if topic:
                current_topic = topic
            continue
        if number_kind in ("example", "practice"):
            finish_current()
            stem = text.strip()
            current = new_question(stem, len(questions), current_topic)
            current["source_type"] = number_kind
            current["_comments"] = list(item.get("comments", []))
            attach_rich_content(current, rich)
            continue
        if not current or not text:
            if current:
                current.setdefault("_comments", []).extend(item.get("comments", []))
                attach_rich_content(current, rich)
            continue
        current.setdefault("_comments", []).extend(item.get("comments", []))
        attach_rich_content(current, rich)
        option, option_content = extract_option(text)
        if option:
            if should_inline_option(current):
                append_text(current, text)
            else:
                current["options"].append({"label": option, "content": option_content, "is_correct": False})
            continue
        sub_label, sub_content = extract_sub_question(text)
        if sub_label:
            current["sub_questions"].append({"title": sub_label, "content": sub_content, "answer": ""})
            continue
        append_text(current, text)

    finish_current()
    return questions


def parse_exam_questions(paragraphs, default_topic=None, rich_rows=None):
    question_part, answer_part = split_answer_section(paragraphs)
    question_rich = rich_rows[: len(question_part)] if rich_rows else None
    questions = parse_exam_question_block(question_part)
    if question_rich:
        current_index = -1
        expected_number = None
        for paragraph_index, text in enumerate(question_part):
            rich = question_rich[paragraph_index] if paragraph_index < len(question_rich) else {}
            stripped = (text or "").strip()
            number, _content = extract_question_number(stripped)
            if number is not None and (expected_number is None or number == expected_number):
                current_index += 1
                expected_number = number + 1
            if 0 <= current_index < len(questions) and (rich.get("assets") or rich.get("formulas")):
                attach_rich_content(questions[current_index], rich)
    answers = parse_exam_answer_blocks(answer_part)
    by_index = {idx: answer for idx, answer in enumerate(answers)}
    by_number = {answer["number"]: answer for answer in answers}
    for idx, question in enumerate(questions):
        answer = by_number.get(question.get("number") or idx + 1) or by_index.get(idx)
        if answer:
            question["answer"] = answer.get("answer", "")
            question["analysis"] = answer.get("explanation", "")
            for sub_index, sub_answer in enumerate(answer.get("sub_answers", [])):
                target = next((item for item in question.get("sub_questions", []) if item.get("title") == sub_answer.get("label")), None)
                if target is None and sub_index < len(question.get("sub_questions", [])):
                    target = question["sub_questions"][sub_index]
                if target is not None:
                    target["answer"] = sub_answer.get("answer", "")
            finalize_question_type(question)
    if rich_rows and answer_part:
        answer_row_offset = len(question_part) + 1
        current_number = None
        for answer_index, text in enumerate(answer_part):
            number, _content = extract_question_number((text or "").strip())
            if number is not None:
                current_number = number
            question = next((item for item in questions if item.get("number") == current_number), None)
            row_index = answer_row_offset + answer_index
            if question and row_index < len(rich_rows):
                rich = rich_rows[row_index]
                if rich.get("assets") or rich.get("formulas"):
                    attach_rich_content(question, rich)
    return questions


def extract_comments(file_path):
    namespace = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
    try:
        with zipfile.ZipFile(file_path, "r") as archive:
            if "word/comments.xml" not in archive.namelist():
                return []
            root = ET.fromstring(archive.read("word/comments.xml"))
            comments = []
            for comment in root.findall(".//w:comment", namespace):
                texts = [node.text or "" for node in comment.findall(".//w:t", namespace)]
                comments.append("".join(texts).strip())
            return comments
    except Exception:
        return []


def extract_paragraphs_from_docx(file_path):
    namespace = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
    paragraphs = []
    with zipfile.ZipFile(file_path, "r") as archive:
        if "word/document.xml" not in archive.namelist():
            raise ValueError("word/document.xml not found")
        root = ET.fromstring(archive.read("word/document.xml"))
        for paragraph in root.findall(".//w:p", namespace):
            text = _paragraph_text_with_markup(paragraph, {
                "w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
                "m": "http://schemas.openxmlformats.org/officeDocument/2006/math",
            })
            if text:
                paragraphs.append(text)
    return paragraphs


def extract_topics(paragraphs):
    topics = []
    for paragraph in paragraphs:
        text = paragraph.strip()
        if text and is_topic_heading(text):
            topic = clean_topic_heading(text)
            if topic and topic not in topics:
                topics.append(topic)
    return topics


def quality_report(questions):
    warnings = {}
    formulas = []
    formula_context = []
    for question_index, question in enumerate(questions):
        if not question.get("stem"):
            warnings["missing_stem"] = warnings.get("missing_stem", 0) + 1
        if not question.get("answer"):
            warnings["missing_answer"] = warnings.get("missing_answer", 0) + 1
        if question.get("options") and len(question["options"]) < 2:
            warnings["few_options"] = warnings.get("few_options", 0) + 1
        if not question.get("options") and any(kind in ("single", "multi") for kind in question.get("question_types", [])):
            warnings["missing_options"] = warnings.get("missing_options", 0) + 1
        for formula in question.get("formulas", []):
            if not isinstance(formula, dict):
                continue
            formulas.append(formula)
            formula_id = str(formula.get("id") or "")
            field = "unknown"
            candidates = [("stem", question.get("stem", "")), ("answer", question.get("answer", "")), ("analysis", question.get("analysis") or question.get("explanation") or "")]
            candidates.extend(("option[%s]" % index, (item.get("content") or item.get("text") or "") if isinstance(item, dict) else str(item)) for index, item in enumerate(question.get("options", []) or []))
            for index, item in enumerate(question.get("sub_questions", []) or []):
                candidates.extend([("subquestion[%s]" % index, item.get("content", "")), ("subanswer[%s]" % index, item.get("answer", ""))])
            for candidate, value in candidates:
                if formula_id and formula_id in _formula_ids_in_markup(value):
                    field = candidate
                    break
            formula_context.append((formula, question_index, question.get("number"), field))
    by_source = {}
    by_status = {}
    issues = []
    for formula, question_index, question_number, field in formula_context:
        source = formula.get("source") or {}
        source_format = source.get("source_format", "unknown")
        status = formula.get("conversion_status", "unknown")
        by_source[source_format] = by_source.get(source_format, 0) + 1
        by_status[status] = by_status.get(status, 0) + 1
        if status in ("approximate", "preview_only", "failed"):
            location = str(source.get("part_name") or "unknown")
            if source.get("paragraph_index") is not None:
                location += ":paragraph[%s]" % source["paragraph_index"]
            if source.get("content_index") is not None:
                location += ":content[%s]" % source["content_index"]
            if source.get("table_row") is not None:
                location += ":table[row=%s,cell=%s,paragraph=%s]" % (source.get("table_row"), source.get("table_cell"), source.get("cell_paragraph"))
            if source.get("comment_id") is not None:
                location += ":comment[%s]" % source.get("comment_id")
            location += ":question[index=%s%s]:field[%s]" % (question_index, ",number=%s" % question_number if question_number is not None else "", field)
            issues.append({
                "formula_id": formula.get("id"),
                "status": status,
                "source_format": source_format,
                "location": location,
                "question_index": question_index,
                "question_number": question_number,
                "field": field,
                "warnings": list(formula.get("warnings") or []),
            })
    return {
        "warnings": warnings,
        "parsed_items": len(questions),
        "formula_import": {
            "total": len(formulas),
            "by_source": by_source,
            "by_status": by_status,
            "needs_review": sum(by_status.get(status, 0) for status in ("approximate", "preview_only", "failed")),
            "issues": issues,
        },
    }


def main():
    if len(sys.argv) < 3:
        print(json.dumps({"error": "usage: parse_word.py <file_path> <source_type> [knowledge_tree]"}, ensure_ascii=False))
        sys.exit(1)

    file_path = sys.argv[1]
    source_type = sys.argv[2]
    if not os.path.exists(file_path):
        print(json.dumps({"error": f"file not found: {file_path}"}, ensure_ascii=False))
        sys.exit(1)

    try:
        if os.environ.get("GEWU_FORCE_DOCX_XML_FALLBACK") == "1":
            raise ImportError("forced docx xml fallback")
        from docx import Document
        doc = Document(file_path)
        rich_rows = read_docx_token_rich_blocks(file_path, collapse_tables=True)
        comment_assets = read_docx_comment_assets(file_path)
        paragraphs = [row.get("text", "") for row in rich_rows] or [paragraph.text for paragraph in doc.paragraphs]
        numbered_items = extract_numbered_items(doc, file_path)
    except ImportError:
        try:
            rich_rows = read_docx_token_rich_blocks(file_path, collapse_tables=True)
            paragraphs = [row.get("text", "") for row in rich_rows]
            comment_assets = read_docx_comment_assets(file_path)
            definitions = read_numbering_definitions(file_path)
            comments = read_docx_comments(file_path)
            comment_formulas = {}
            for row in import_part_formulas(file_path, "word/comments.xml"):
                if row.comment_id:
                    comment_formulas.setdefault(row.comment_id, []).extend(row.formulas)
            numbered_items = extract_numbered_items_from_xml(file_path, definitions, comments, {}, comment_formulas)
        except Exception as exc:
            print(json.dumps({"error": f"cannot open Word document without python-docx: {exc}"}, ensure_ascii=False))
            sys.exit(1)
    except Exception as exc:
        try:
            rich_rows = read_docx_token_rich_blocks(file_path, collapse_tables=True)
            paragraphs = [row.get("text", "") for row in rich_rows]
            comment_assets = read_docx_comment_assets(file_path)
            definitions = read_numbering_definitions(file_path)
            comments = read_docx_comments(file_path)
            comment_formulas = {}
            for row in import_part_formulas(file_path, "word/comments.xml"):
                if row.comment_id:
                    comment_formulas.setdefault(row.comment_id, []).extend(row.formulas)
            numbered_items = extract_numbered_items_from_xml(file_path, definitions, comments, {}, comment_formulas)
        except Exception:
            print(json.dumps({"error": f"cannot open Word document: {exc}"}, ensure_ascii=False))
            sys.exit(1)
    if source_type == "auto":
        source_type = "exam" if any("参考答案" in paragraph or "答案" in paragraph for paragraph in paragraphs) else "lecture"

    default_topic = derive_topic_from_filename(file_path) if source_type == "lecture" else ""
    if source_type == "exam":
        questions = parse_exam_questions(paragraphs, default_topic, rich_rows)
    elif numbered_items:
        questions = parse_lecture_numbered_items(numbered_items, default_topic)
    else:
        questions = []
    asset_rows = list(rich_rows or [])
    if comment_assets:
        asset_rows.append({"assets": comment_assets})
    attach_referenced_assets_from_rich_rows(questions, asset_rows)
    resolve_drawings(questions, _image_tag)

    for question in questions:
        question["rich_content"] = build_question_rich_content(question)

    result = {
        "success": True,
        "source_type": source_type,
        "count": len(questions),
        "questions": questions,
        "topics": extract_topics(paragraphs) or ([default_topic] if default_topic else []),
        "knowledge_points": sorted({kp for question in questions for kp in question.get("knowledge_points", []) if kp}),
        "quality_report": quality_report(questions),
    }
    result["quality_report"]["image_cleanup"] = {
        "removed_count": sum(len(row.get("removed_images", [])) for row in rich_rows or []),
        "removed_images": [image for row in rich_rows or [] for image in row.get("removed_images", [])],
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
