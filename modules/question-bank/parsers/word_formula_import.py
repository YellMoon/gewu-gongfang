"""Normalize formula tokens from any Word part into public FormulaDocument rows."""

from __future__ import annotations

import hashlib
import xml.etree.ElementTree as ET
import zipfile
from dataclasses import dataclass
from pathlib import Path

from formula_eq import collect_eq_fields, convert_eq_to_latex
from formula_mathtype import convert_mathtype_ole, convert_mathtype_wmf, convert_mathtype_oles_to_mathml_batch, is_mathtype_wmf
from formula_model import FormulaConversionResult, FormulaDocument, FormulaSource
from formula_omml import convert_omml_to_latex
from word_content import WordParagraph, WordToken, read_word_part


@dataclass(frozen=True)
class ImportedFormulaRow:
    part_name: str
    paragraph_index: int
    comment_id: str | None
    formulas: tuple[dict, ...]


def _digest(data: bytes | str) -> str:
    payload = data.encode("utf-8") if isinstance(data, str) else data
    return "sha256:" + hashlib.sha256(payload).hexdigest()


def _formula_id(part_name: str, paragraph_index: int, content_index: int, source_format: str, payload_hash: str) -> str:
    seed = "%s|%d|%d|%s|%s" % (part_name, paragraph_index, content_index, source_format, payload_hash)
    return "formula-" + hashlib.sha256(seed.encode("utf-8")).hexdigest()[:24]


def _document(
    row: WordParagraph,
    content_index: int,
    source_format: str,
    conversion,
    payload: bytes | str,
    payload_ref: str | None = None,
    preview_ref: str | None = None,
    rel_id: str | None = None,
) -> FormulaDocument:
    payload_hash = _digest(payload)
    return FormulaDocument(
        formula_id=_formula_id(row.part_name, row.paragraph_index, content_index, source_format, payload_hash),
        canonical_latex=conversion.canonical_latex,
        normalized_mathml=getattr(conversion, "normalized_mathml", None),
        display_mode="inline",
        source=FormulaSource(
            source_format=source_format,
            part_name=row.part_name,
            paragraph_index=row.paragraph_index,
            comment_id=row.comment_id,
            rel_id=rel_id,
            content_index=content_index,
            table_row=row.tokens[content_index].source.table_row if content_index < len(row.tokens) else None,
            table_cell=row.tokens[content_index].source.table_cell if content_index < len(row.tokens) else None,
            cell_paragraph=row.tokens[content_index].source.cell_paragraph if content_index < len(row.tokens) else None,
            payload_hash=payload_hash,
            payload_ref=payload_ref,
            preview_ref=preview_ref,
            raw_payload=payload,
        ),
        conversion_status=conversion.status,
        warnings=conversion.warnings,
    )


def is_formula_ole(token: WordToken) -> bool:
    """Drawing and movie previews remain ordinary images. Never run the object."""
    return token.kind == "ole" and (token.prog_id or "").casefold() not in {"flash.movie", "axglyph.document"}


def _ole_previews(row: WordParagraph, part_names: set[str]) -> dict[int, WordToken]:
    """Pair preview occurrences, not filenames or all images in a paragraph."""
    paired: dict[int, WordToken] = {}
    used: set[int] = set()
    for index, token in enumerate(row.tokens):
        if not is_formula_ole(token) or token.target not in part_names:
            continue
        # The Word walker emits OLE before its preview. Older files without
        # ShapeID sometimes put the preview alone in the next drawing run.
        for image in row.tokens[index + 1:]:
            if image.kind not in {"image", "ole"}:
                break
            if not token.preview_rel_id and image.kind != "image":
                break
            if image.kind == "image" and (not token.preview_rel_id or image.rel_id == token.preview_rel_id):
                if image.target and image.source.content_index not in used:
                    paired[token.source.content_index] = image
                    used.add(image.source.content_index)
                break
    return paired


def _import_row(archive: zipfile.ZipFile, row: WordParagraph, previews: dict[int, WordToken],
                ole_conversions: dict[int, FormulaConversionResult]) -> ImportedFormulaRow:
    candidates: list[tuple[int, FormulaDocument]] = []
    preview_indices = {image.source.content_index for image in previews.values()}

    for token in row.tokens:
        if token.kind == "omml" and token.xml:
            conversion = convert_omml_to_latex(ET.fromstring(token.xml))
            candidates.append((token.source.content_index, _document(row, token.source.content_index, "omml", conversion, token.xml)))
        elif is_formula_ole(token) and token.target and token.target in archive.namelist():
            ole_data = archive.read(token.target)
            preview = previews.get(token.source.content_index)
            preview_ref = preview.target if preview else None
            conversion = ole_conversions[token.source.content_index]
            if (not conversion.canonical_latex and preview_ref and preview_ref.lower().endswith(".wmf")
                    and preview_ref in archive.namelist()):
                # Only use the matching, visible Word preview. If neither
                # representation has a complete equation, retain the review flag.
                data = archive.read(preview_ref)
                if is_mathtype_wmf(data):
                    visible = convert_mathtype_wmf(data, preview_ref=preview_ref)
                    if visible.status == "complete" and visible.canonical_latex:
                        conversion = visible
            candidates.append(
                (
                    token.source.content_index,
                    _document(
                        row,
                        token.source.content_index,
                        "mathtype",
                        conversion,
                        ole_data,
                        payload_ref=token.target,
                        preview_ref=preview_ref,
                        rel_id=token.rel_id,
                    ),
                )
            )

    for token in row.tokens:
        if (token.kind != 'image' or not token.target or token.source.content_index in preview_indices
                or not token.target.lower().endswith('.wmf') or token.target not in archive.namelist()):
            continue
        data = archive.read(token.target)
        if not is_mathtype_wmf(data):
            continue
        conversion = convert_mathtype_wmf(data, preview_ref=token.target)
        # Keep failed conversions in the review inventory; never invent formula text.
        candidates.append((token.source.content_index, _document(
            row, token.source.content_index, 'mathtype', conversion, data,
            payload_ref=token.target, preview_ref=token.target, rel_id=token.rel_id,
        )))

    for field in collect_eq_fields(row.tokens):
        conversion = convert_eq_to_latex(field.conversion_instruction or field.instruction, field.visible_result)
        candidates.append(
            (
                field.start_index,
                _document(row, field.start_index, "eq_field", conversion, field.instruction),
            )
        )

    candidates.sort(key=lambda item: item[0])
    return ImportedFormulaRow(
        row.part_name,
        row.paragraph_index,
        row.comment_id,
        tuple(formula.to_public_dict() for _index, formula in candidates),
    )


def import_part_formulas(docx_path: str | Path, part_name: str, *,
                         rows: list[WordParagraph] | None = None) -> list[ImportedFormulaRow]:
    if rows is None:
        rows = read_word_part(docx_path, part_name)
    with zipfile.ZipFile(docx_path, "r") as archive:
        part_names = set(archive.namelist())
        pairs = [(row, _ole_previews(row, part_names)) for row in rows]
        ole_payloads = [
            archive.read(token.target)
            for row in rows
            for token in row.tokens
            if is_formula_ole(token) and token.target and token.target in part_names
        ]
        if ole_payloads:
            convert_mathtype_oles_to_mathml_batch(ole_payloads)
        # Batch standalone WMFs and previews only for missing OLE equations.
        # Resolve the original pairing per occurrence, even for repeated images.
        prepared = []
        wmf_payloads = []
        for row, previews in pairs:
            ole_conversions = {}
            for token in row.tokens:
                if is_formula_ole(token) and token.target and token.target in part_names:
                    preview = previews.get(token.source.content_index)
                    ole_conversions[token.source.content_index] = convert_mathtype_ole(
                        archive.read(token.target), preview_ref=preview.target if preview else None)
            skip = {p.source.content_index for i, p in previews.items() if ole_conversions[i].canonical_latex}
            prepared.append((row, previews, ole_conversions))
            for token in row.tokens:
                if (token.kind == 'image' and token.target and token.target.lower().endswith('.wmf')
                        and token.target in part_names and token.source.content_index not in skip):
                    data = archive.read(token.target)
                    if is_mathtype_wmf(data):
                        wmf_payloads.append(data)
        if wmf_payloads:
            convert_mathtype_oles_to_mathml_batch(wmf_payloads, file_suffix='.wmf')
        return [_import_row(archive, *item) for item in prepared]
