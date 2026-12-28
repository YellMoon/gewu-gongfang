"""Batched MathType OLE to MathML/LaTeX conversion with safe caching."""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Callable, Iterable

from formula_mathml import convert_mathml_to_latex
from formula_model import FormulaConversionResult


MATHTYPE_BATCH_SENTINEL = "__GEWU_MATHTYPE_BATCH_JSON__"
_CACHE: dict[str, str | None] = {}


def mathtype_cache_key(ole_data: bytes, file_suffix: str = '.bin') -> str:
    return ('' if file_suffix == '.bin' else file_suffix + ':') + hashlib.sha256(ole_data).hexdigest()


def clear_mathtype_cache() -> None:
    _CACHE.clear()


def set_cached_mathml(key: str, mathml: str | None) -> None:
    _CACHE[key] = mathml


def extract_mathml_from_converter_output(output: str | None) -> str | None:
    if not output:
        return None
    match = re.search(r"(?:<\?xml[^>]*>\s*)?<math\b.*?</math>", output, flags=re.S | re.I)
    return match.group(0) if match else None


def _legacy_mtef_slot(slot: ET.Element) -> ET.Element:
    """Translate only understood Equation 3 / MathType templates, including prescripts."""
    row = ET.Element("mrow")
    metadata = {"options", "end", "sub", "sub2", "size", "full", "color", "color_def"}
    for node in slot:
        if node.tag in metadata:
            continue
        if node.tag == "char":
            if any(child.tag not in {"options", "typeface", "mt_code_value", "font_position", "variation"} for child in node):
                raise ValueError("unsupported MTEF character embellishment")
            char = chr(int(node.findtext("mt_code_value", ""), 16))
            if char.isspace():
                continue
            if not (char.isalnum() or char in "+−-=→↔⇌×·≥≤≠<>(),.[]"):
                raise ValueError("unsupported MTEF character")
            tag = "mn" if char.isdecimal() else "mi" if char.isalpha() else "mo"
            ET.SubElement(row, tag).text = char
            continue
        if node.tag != "tmpl" or any(child.tag not in metadata | {
            "selector", "variation", "template_specific_options", "slot", "char"
        } for child in node):
            raise ValueError("unsupported MTEF object")
        selector = node.findtext("selector")
        variants = {v.text for v in node.findall("variation")}
        args = [_legacy_mtef_slot(s) for s in node.findall("slot")]
        if selector == "tmBAR" and len(args) == 1 and variants == {"tvFENCE_L", "tvFENCE_R"}:
            ET.SubElement(row, "mfenced", {"open": "|", "close": "|"}).append(args[0])
        elif node.find("char") is not None:
            raise ValueError("unsupported MTEF template glyph")
        elif selector == "tmOBAR" and len(args) == 1 and not variants:
            over = ET.SubElement(row, "mover")
            over.append(args[0])
            ET.SubElement(over, "mo").text = "\u0305"
        elif selector == "tmFRACT" and len(args) == 2 and variants <= {"tvFR_FULL"} and all(map(len, args)):
            ET.SubElement(row, "mfrac").extend(args)
        elif selector in {"tmSUB", "tmSUP", "tmSUBSUP"} and len(args) == 2 and variants <= {"tvSU_PRECEDES"}:
            kind = {(True, False): "tmSUB", (False, True): "tmSUP", (True, True): "tmSUBSUP"}.get(
                (len(args[0]) > 0, len(args[1]) > 0))
            if kind != selector:
                raise ValueError("invalid MTEF script slots")
            # Some producers use ordinary SUBSUP in front of an isotope,
            # leaving the base empty at the beginning of a row or after +/→.
            before = (not len(row) or row[-1].tag == "mo" and row[-1].text not in (")", "]")
                      or selector == "tmSUBSUP" and "tvSU_PRECEDES" in variants)
            if before:
                base = ET.Element("mrow")
            else:
                base = row[-1]
                row.remove(base)
            if base.tag == "msub" and kind == "tmSUP":
                ET.SubElement(row, "msubsup").extend([*base, args[1]])
            elif base.tag == "msup" and kind == "tmSUB":
                ET.SubElement(row, "msubsup").extend([base[0], args[0], base[1]])
            elif base.tag in {"msub", "msup", "msubsup"}:
                raise ValueError("repeated MTEF script")
            else:
                scripted = ET.SubElement(row, {"tmSUB": "msub", "tmSUP": "msup", "tmSUBSUP": "msubsup"}[kind])
                scripted.append(base)
                scripted.extend(a for a in args if len(a))
        else:
            raise ValueError("unsupported MTEF template")
    return row


def _recover_mathml(item) -> str | None:
    if isinstance(item, str):
        return extract_mathml_from_converter_output(item)
    if not isinstance(item, dict) or not isinstance(item.get("mtef"), str):
        return None
    try:
        mtef = ET.fromstring(item["mtef"]).find("mtef")
        if mtef is None or mtef.findtext("mtef_version") not in ("3", "5") or len(mtef.findall("slot")) != 1:
            raise ValueError("unsupported MTEF version or layout")
        math = ET.Element("math")
        math.append(_legacy_mtef_slot(mtef.find("slot")))
        return ET.tostring(math, encoding="unicode")
    except (ET.ParseError, ValueError, OverflowError, RecursionError):
        original = item.get("original")
        return extract_mathml_from_converter_output(original) if isinstance(original, str) else None


def parse_mathtype_batch_stdout(stdout: str) -> list[str | None] | None:
    marker_index = stdout.rfind(MATHTYPE_BATCH_SENTINEL)
    if marker_index < 0:
        return None
    try:
        decoded = json.loads(stdout[marker_index + len(MATHTYPE_BATCH_SENTINEL):].strip())
    except json.JSONDecodeError:
        return None
    if not isinstance(decoded, list):
        return None
    return [_recover_mathml(item) for item in decoded]


def find_ruby_executable() -> str | None:
    configured = os.environ.get("GEWU_RUBY_BIN") or os.environ.get("RUBY_BIN")
    if configured and Path(configured).is_file():
        return configured
    project_root = Path(__file__).resolve().parents[3]
    candidates = [
        project_root / "runtime" / "ruby" / "bin" / "ruby.exe",
        project_root / "runtime" / "ruby" / "bin" / "ruby",
    ]
    for candidate in candidates:
        if candidate.is_file():
            return str(candidate)
    return shutil.which("ruby")


def _ruby_environment(ruby: str) -> dict[str, str]:
    env = dict(os.environ)
    ruby_root = Path(ruby).resolve().parent.parent
    gem_root = ruby_root / "lib" / "ruby" / "gems" / "3.3.0"
    if gem_root.is_dir():
        env["GEM_HOME"] = str(gem_root)
        env["GEM_PATH"] = str(gem_root)
    env["RUBYOPT"] = "-EUTF-8:UTF-8"
    return env


def convert_mathtype_oles_to_mathml_batch(
    ole_datas: Iterable[bytes],
    runner: Callable = subprocess.run,
    *, file_suffix: str = '.bin',
) -> dict[str, str | None]:
    if file_suffix not in {'.bin', '.wmf'}:
        raise ValueError('unsupported MathType container format')
    unique: list[tuple[str, bytes]] = []
    seen: set[str] = set()
    for ole_data in ole_datas:
        key = mathtype_cache_key(ole_data, file_suffix)
        if key in seen:
            continue
        seen.add(key)
        if key not in _CACHE:
            unique.append((key, ole_data))
    if not unique:
        return {key: _CACHE.get(key) for key in seen}
    ruby = find_ruby_executable()
    if not ruby:
        for key, _data in unique:
            _CACHE[key] = None
        return {key: _CACHE.get(key) for key in seen}

    try:
        with tempfile.TemporaryDirectory(prefix="gewu-mathtype-") as temp_dir:
            paths: list[str] = []
            for index, (_key, data) in enumerate(unique):
                path = Path(temp_dir) / ("formula_%d%s" % (index, file_suffix))
                path.write_bytes(data)
                paths.append(str(path))
            script = (
                "require 'json'; require 'mathtype_to_mathml_plus'; "
                # The XSLT layer fails on some old Equation objects and
                # left-hand indices. Recover the parsed MTEF for these only.
                "results = ARGV.map do |path| "
                "xml = begin; MathTypeToMathMLPlus::Converter.new(path).convert; rescue StandardError, NotImplementedError; nil end; "
                "next xml if xml && xml.include?('<math') && !xml.include?('mmultiscripts'); "
                "begin; {'mtef'=>Mathtype::Converter.new(path).xml.doc.to_xml, 'original'=>xml}; "
                "rescue StandardError, NotImplementedError; xml end; end; "
                "print '%s'; puts JSON.generate(results)" % MATHTYPE_BATCH_SENTINEL
            )
            completed = runner(
                [ruby, "-e", script, *paths],
                check=True,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=max(20, 12 + len(paths) * 10),
                env=_ruby_environment(ruby),
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
    except Exception:
        for key, _data in unique:
            _CACHE[key] = None
        return {key: _CACHE.get(key) for key in seen}

    converted = parse_mathtype_batch_stdout(completed.stdout)
    if converted is None or len(converted) != len(unique):
        for key, _data in unique:
            _CACHE[key] = None
        return {key: _CACHE.get(key) for key in seen}
    for (key, _data), mathml in zip(unique, converted):
        _CACHE[key] = mathml
    return {key: _CACHE.get(key) for key in seen}


def convert_mathtype_ole_to_mathml(ole_data: bytes, runner: Callable = subprocess.run) -> str | None:
    key = mathtype_cache_key(ole_data)
    if key in _CACHE:
        return _CACHE[key]
    return convert_mathtype_oles_to_mathml_batch([ole_data], runner=runner).get(key)


def convert_mathtype_ole(
    ole_data: bytes,
    preview_ref: str | None = None,
    runner: Callable = subprocess.run,
) -> FormulaConversionResult:
    mathml = convert_mathtype_ole_to_mathml(ole_data, runner=runner)
    return _conversion_result(mathml, preview_ref)


def convert_mathtype_wmf(data: bytes, preview_ref: str | None = None, runner: Callable = subprocess.run) -> FormulaConversionResult:
    results = convert_mathtype_oles_to_mathml_batch([data], runner=runner, file_suffix='.wmf')
    return _conversion_result(results.get(mathtype_cache_key(data, '.wmf')), preview_ref)


def is_mathtype_wmf(data: bytes) -> bool:
    return b'MathTypeUU' in data or b'AppsMFCC\x01' in data


def _conversion_result(mathml: str | None, preview_ref: str | None) -> FormulaConversionResult:
    if not mathml:
        return FormulaConversionResult(
            "preview_only" if preview_ref else "failed",
            preview_ref=preview_ref,
            warnings=("MathType OLE conversion unavailable or failed",),
        )
    converted = convert_mathml_to_latex(mathml)
    latex = converted.canonical_latex or ""
    if "校园号" in latex and ("版权所有" in latex or "编辑公式" in latex):
        # A provider's editing notice is not the equation shown in Word.
        return FormulaConversionResult(
            "preview_only" if preview_ref else "failed",
            preview_ref=preview_ref,
            warnings=("公式对象仅含原平台编辑提示，请核对 Word 中的原始预览。",),
        )
    return FormulaConversionResult(
        converted.status,
        canonical_latex=converted.canonical_latex,
        normalized_mathml=mathml,
        preview_ref=preview_ref,
        warnings=converted.warnings,
    )
