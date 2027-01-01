"""Read-only Word duplicate detection, shared by the desktop and portable skills.

Only a nonempty contentKey is suitable for deduplication. familyKey deliberately
groups *different* editions for a human-readable notice and is never evidence
that two files can be substituted for one another.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
import unicodedata
from xml.parsers import expat
import zipfile
import zlib


MAX_FILE = 128 * 1024**2
MAX_EXPANDED = 384 * 1024**2
MAX_XML = 32 * 1024**2
MAX_PARTS = 8192
MAX_INPUT = 4 * 1024**2
BLOCK = 256 * 1024
COPY = re.compile(r'^(?:(?:副本|复件|复制|copy of)[ _\-]+)+', re.I)
EDITION = re.compile(
    r'[\s_.\-]*(?:\(\s*\d{1,4}\s*\)|[\(【\[]?\s*'
    r'(?:副本|复件|复制|copy|第\s*\d+\s*版|[vV]\s*\d+(?:\.\d+)*|'
    r'(?:修订|更新|修改|修正|最终|定稿|原始|初稿|校对|打印|新版|旧版|学生|教师|老师|'
    r'含参考答案|参考答案|含答案|无答案|含解析|无解析|解析|答案)版?)'
    r'\s*\d{0,3}\s*[\)】\]]?)$', re.I)


def family_key(path):
    name = unicodedata.normalize('NFKC', path.stem).strip().casefold()
    stem = COPY.sub('', name)
    for _ in range(8):
        shorter = EDITION.sub('', stem)
        if not shorter or shorter == stem:
            break
        stem = shorter
    return re.sub(r'\s+', '', stem or name)


class UnsafeDocument(ValueError):
    """Only fixed, non-sensitive messages are suitable for the import report."""


def _stream(source):
    digest = hashlib.sha256()
    size = 0
    while chunk := source.read(BLOCK):
        size += len(chunk)
        if size > MAX_FILE:
            raise UnsafeDocument('文件或附件超过单件大小上限')
        digest.update(chunk)
    return digest.digest()


# Expanded names distinguish math and text and do not depend on prefix spelling.
W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main\x1f'
R = 'http://schemas.openxmlformats.org/package/2006/relationships\x1f'
T = 'http://schemas.openxmlformats.org/package/2006/content-types\x1f'
W14 = 'http://schemas.microsoft.com/office/word/2010/wordml\x1f'
EDIT_ATTRS = {W + 'rsid' + suffix for suffix in ('R', 'RPr', 'Del', 'P', 'RDefault', 'Tr', 'Sect')}
EDIT_ATTRS.update((W14 + 'paraId', W14 + 'textId'))
PROPERTIES = {'docProps/core.xml', 'docProps/app.xml', 'docProps/thumbnail.jpeg', 'docProps/thumbnail.png'}


def _xml(source, part):
    """Stream canonical XML tokens. Never strip words, punctuation, formulas,
    styles, list definitions, comment anchors, r:ids or relationship targets.
    Zero delimits tokens because it is not a valid XML character.
    """
    parser = expat.ParserCreate(namespace_separator='\x1f')
    parser.buffer_text = True
    digest = hashlib.sha256()
    emit = digest.update
    depth = ignored = count = 0
    root = None

    def start(name, attrs):
        nonlocal depth, ignored, count, root
        depth += 1
        count += 1
        if depth > 256 or count > 600000:
            raise UnsafeDocument('XML 层级或节点数超过上限')
        if depth == 1:
            root = name
        if ignored:
            return
        if ((part == 'word/settings.xml' and depth == 2 and name == W + 'rsids')
                or (part == '_rels/.rels' and name == R + 'Relationship'
                    and attrs.get('Target', '').lstrip('/') in PROPERTIES)
                or (part == '[Content_Types].xml' and name == T + 'Override'
                    and attrs.get('PartName', '').lstrip('/') in PROPERTIES)):
            ignored = depth
            return
        emit(b'\0<' + name.encode() + b'\0')
        for key in sorted(attrs):
            if key in EDIT_ATTRS or (name == W + 'comment' and key == W + 'date'):
                continue
            emit(b'A' + key.encode() + b'\0' + attrs[key].encode() + b'\0')
        emit(b'T')

    def end(_name):
        nonlocal depth, ignored
        if not ignored:
            emit(b'\0>')
        if depth == ignored:
            ignored = 0
        depth -= 1

    def text(value):
        if not ignored:
            emit(value.encode())

    def reject_dtd(*_args):
        raise UnsafeDocument('XML 含不支持的文档类型声明')

    parser.StartDoctypeDeclHandler = reject_dtd
    parser.StartElementHandler = start
    parser.EndElementHandler = end
    parser.CharacterDataHandler = text
    parser.ProcessingInstructionHandler = lambda name, data: emit(b'\0?' + name.encode() + b'\0' + data.encode() + b'\0')
    while chunk := source.read(BLOCK):
        parser.Parse(chunk, False)
    parser.Parse(b'', True)
    if part == 'word/document.xml' and root != W + 'document':
        raise UnsafeDocument('无法确认 Word 正文结构')
    return digest.digest()


def _group(name):
    if name == 'word/document.xml':
        return '正文与公式'
    if name.startswith(('word/numbering.', 'word/_rels/numbering.')):
        return '编号'
    if name.startswith(('word/comments', 'word/_rels/comments')):
        return '批注'
    if name.startswith(('word/header', 'word/footer', 'word/_rels/header', 'word/_rels/footer')):
        return '页眉页脚'
    if name.startswith(('word/media/', 'word/embeddings/', 'word/drawings/', 'word/charts/', 'word/diagrams/')):
        return '图片与对象'
    return '其他'


def _package(source):
    digest = hashlib.sha256(b'word-parts-v1\0')
    groups = {}
    with zipfile.ZipFile(source) as archive:
        parts = archive.infolist()
        if len(parts) > MAX_PARTS or sum(item.file_size for item in parts) > MAX_EXPANDED:
            raise UnsafeDocument('文档附件过多或解压体积超过上限')
        if 'word/document.xml' not in archive.NameToInfo:
            raise UnsafeDocument('缺少 Word 正文')
        seen = set()
        for item in sorted(parts, key=lambda x: x.filename):
            name = item.filename
            if item.is_dir():
                continue
            if (item.flag_bits & 1 or item.orig_filename != name or name.casefold() in seen
                    or '\\' in name or any(p in ('', '.', '..') for p in name.split('/'))):
                raise UnsafeDocument('文档含加密、重名或异常附件')
            seen.add(name.casefold())
            if name in PROPERTIES:
                continue
            xml = name.endswith(('.xml', '.rels'))
            if item.file_size > (MAX_XML if xml else MAX_FILE):
                raise UnsafeDocument('文档内单个部件超过上限')
            if item.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
                raise UnsafeDocument('文档内部压缩格式不受支持')
            with archive.open(item) as member:
                value = _xml(member, name) if xml else _stream(member)
            entry = name.encode() + b'\0' + value
            digest.update(entry)
            group = _group(name)
            if group not in groups:
                groups[group] = hashlib.sha256()
            groups[group].update(entry)
    return 'word:' + digest.hexdigest(), {group: h.hexdigest() for group, h in groups.items()}


def _stamp(info):
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def identify(path):
    """Return one identity per input, preserving input order even on failures."""
    result = dict(sha256='', contentKey='', familyKey='')
    try:
        file = Path(path)
        result['familyKey'] = family_key(file)
        ext = file.suffix.lower()
        if ext not in ('.docx', '.doc') or file.name.startswith(('~$', '.')):
            raise UnsafeDocument('已忽略非 Word 正文或临时文件')
        info = file.lstat()
        if not stat.S_ISREG(info.st_mode) or file.is_symlink():
            raise UnsafeDocument('已忽略链接或非常规文件')
        if not 0 < info.st_size <= MAX_FILE:
            raise UnsafeDocument('文件为空或超过 128 MiB')
        with file.open('rb') as src:
            # Windows fstat and lstat may expose different ctime semantics.
            # Compare each snapshot with the same API after both streaming passes.
            opened = os.fstat(src.fileno())
            if not os.path.samestat(info, opened):
                raise UnsafeDocument('打开文件时内容被替换，请重新扫描')
            raw = _stream(src).hex()
            key = 'raw:' + raw
            parts = None
            if ext == '.docx':
                try:
                    key, parts = _package(src)
                except UnsafeDocument as exc:
                    result['warning'] = f'{exc}，仅比较文件字节'
                except (zipfile.BadZipFile, OSError, expat.ExpatError, zlib.error,
                        ValueError, LookupError, RuntimeError, EOFError):
                    result['warning'] = '无法完整读取 DOCX 内容，仅比较文件字节'
            else:
                result['warning'] = '旧版 DOC 仅比较文件字节'
            if _stamp(opened) != _stamp(os.fstat(src.fileno())) or _stamp(info) != _stamp(file.lstat()):
                raise UnsafeDocument('比对期间文件发生变化，请重新扫描')
            result.update(sha256=raw, contentKey=key)
            if parts:
                result['parts'] = parts
    except UnsafeDocument as exc:
        result['warning'] = str(exc)
    except (OSError, TypeError, ValueError):
        result['warning'] = '无法读取原件，请检查文件是否存在及读取权限'
    return result


def main():
    data = sys.stdin.buffer.read(MAX_INPUT + 1)
    if len(data) > MAX_INPUT:
        return 2
    try:
        paths = json.loads(data.decode('utf-8-sig'))
        if (not isinstance(paths, list) or len(paths) > 2048
                or any(not isinstance(p, str) or len(p) > 32767 or not Path(p).is_absolute() for p in paths)):
            return 2
    except (ValueError, RecursionError):
        return 2
    sys.stdout.buffer.write(json.dumps([identify(path) for path in paths], ensure_ascii=True).encode('ascii'))
    return 0


if __name__ == '__main__':
    sys.exit(main())
