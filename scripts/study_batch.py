"""Prepare reviewed lectures for Gewu desktop. Never connects to the network.

scan FOLDER [FOLDER ...] [--questions | --draft]
build FOLDER [FOLDER ...] --plan review.json [--apply]

Only build --apply cuts clips and atomically publishes .gewu-lecture.json.
No copy of the original recording or lecture is needed.
"""
import argparse
from collections import defaultdict
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import unicodedata
import zipfile
from xml.etree import ElementTree

import study_video as video

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "modules/question-bank/parsers"))
from parse_study_lecture import parse_lecture

MANIFEST = ".gewu-lecture.json"
STATE = ".gewu-lecture-state"
MAGIC = b"gewu-study-batch-v1"
MAX_JSON = 16 * 1024**2
SUFFIX = re.compile(r"[（(]逐题[）)]$")
SEPARATOR = re.compile(r"[\s._＋+、，,：:－—–-]+")
SUPPLEMENT = re.compile(r"(?:参考答案|答案附册|答案汇总|答案与解析|答案解析|答案版|答案)[）)】\]\s]*$", re.I)
LABEL = re.compile(r"(例(?:题)?|T|练习题?)?[\s._:+、-]*(?<![0-9])([0-9]{1,5})\s*[)】\]]?$", re.I)
GROUP = re.compile(r"第\s*([0-9]+)\s*组")
ERRORS = (ValueError, OSError, zipfile.BadZipFile, ElementTree.ParseError, RuntimeError, OverflowError, KeyError, IndexError)


def fold(text):
    return unicodedata.normalize("NFC", text).casefold()


def ensure(condition, reason):
    if not condition:
        raise ValueError(reason)


def schema(value, required, optional=()):
    ensure(isinstance(value, dict) and set(required) <= value.keys() <= set(required) | set(optional),
           "计划字段不完整或多余。必填 " + ", ".join(required) + "，可选 " + ", ".join(optional))


def unique_object(pairs):
    obj = dict(pairs)
    ensure(len(obj) == len(pairs), "JSON 对象中存在同名字段。")
    return obj


def read_json(path, limit=MAX_JSON):
    ensure(path.stat().st_size <= limit, f"{path.name} 文件过大。")
    return json.loads(path.read_text(encoding="utf-8-sig"), object_pairs_hook=unique_object)


def encoded(obj):
    data = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    ensure(len(data) <= MAX_JSON, "单个目录的清单过大，请缩小本次处理范围。")
    return data


def inside(root, name):
    # Accept portable relative paths only. Check every component, including
    # dangling links, NTFS junctions, alternate streams and device names.
    ensure(isinstance(name, str) and name and len(name.encode("utf-16-le")) <= 2048
           and name.count("/") < 16 and not re.search(r'[:\\*?"<>|\x00-\x1f]', name),
           f"请使用目录内的相对路径和正斜杠 {name!r}")
    path = root
    for part in name.split("/"):
        ensure(part and part[-1] not in ". " and not re.match(r"^(?:con|nul|prn|aux|com\d|lpt\d)(?:\.|$)", part, re.I)
               and not getattr(os.path, "isreserved", lambda _: False)(part),
               f"路径无效 {name}")
        path /= part
        ensure(not path.is_symlink() and not getattr(path, "is_junction", lambda: False)()
               and path.resolve() == path, f"跳过链接或别名 {name}")
    return path


def file_in(root, name, suffix):
    path = inside(root, name)
    ensure(path.suffix.lower() == suffix and path.is_file() and path.stat().st_size > 0,
           f"未找到非空 {suffix} 文件 {name}")
    return path


def source_type(root, name):
    from study_solution_source import classify_source
    return classify_source(file_in(root, name, ".docx"))


def solution_book(root, name, kind):
    from study_solution_source import validate_source
    ensure(kind in ("exam", "topic"), "无效解析来源。")
    ensure(isinstance(name, str) and "/" not in name and not name.startswith("~$"), "请选择目录内的 Word 正文。")
    doc = file_in(root, name, ".docx")
    ensure(doc.stat().st_size <= 64 * 1024**2, "单份解析资料超过 64 MiB。")
    before = video.identity(doc)
    validate_source(doc, kind)
    result = dict(file=name, lecture=title_for(doc), sha256=video.sha256(doc), sourceType=kind, videos=[], sources=[])
    ensure(video.identity(doc) == before, "读取时解析资料发生变化。")
    return result


def solution_rows(root, name, kind):
    """Use the same source numbers as the structured desktop parser, never row indexes."""
    from study_solution_source import read_questions
    ensure(kind in ("exam", "topic"), "试卷或题集类型无效。")
    rows = read_questions(file_in(root, name, ".docx"), kind)
    numbers = [q["number"] for q in rows]
    ensure(1 <= len(rows) <= 500 and all(type(n) is int and 0 < n <= 99999 for n in numbers)
           and len(set(numbers)) == len(rows), "试题编号缺失或重复，不匹配视频。")
    return [dict(kind="exercise", group=1, number=q["number"], stem=q["stem"]) for q in rows]


def book(root, name):
    ensure(isinstance(name, str) and "/" not in name and not name.startswith("~$"), "请选择目录内的 DOCX 正文。")
    doc = file_in(root, name, ".docx")
    ensure(not SUPPLEMENT.search(doc.stem), "疑似答案附册，请选讲义正文。")
    ensure(doc.stat().st_size <= 128 * 1024**2, "单份讲义超过 128 MiB。")
    before = video.identity(doc)
    parsed = parse_lecture(doc)
    rows = parsed["questions"]
    ensure(1 <= len(rows) <= 500, "未识别到自动编号试题或超出单份 500 题。")
    sha = video.sha256(doc)
    ensure(video.identity(doc) == before, f"读取时讲义发生变化 {name}")
    # Same independent chapter restarts as public/studyLanFolder.js.
    previous = {}
    for q in rows:
        last = previous.get(q["kind"])
        q["group"] = 1 if last is None else last["group"] + int(q["number"] <= last["number"])
        previous[q["kind"]] = q
    return sha, rows, parsed["warnings"]


def label_of(q):
    return ("例" if q["kind"] == "example" else "T") + str(q["number"])


def number_in(rows, label, group=None):
    ensure(isinstance(label, str) and re.fullmatch(r"(?:例|T)?[1-9][0-9]{0,4}", label),
           f"题号应为 例1、T1 或 1，收到 {label!r}")
    if group is not None:
        ensure(type(group) is int and 1 <= group <= 500, "分组必须是 1 到 500 的整数。")
    if label[0].isdigit():
        label = "T" + label
    targets = [q for q in rows if label_of(q) == label and (group is None or q["group"] == group)]
    ensure(targets, f"讲义中没有对应题号 {label}，请核对分组。")
    ensure(len(targets) == 1, f"讲义中 {label} 重号，需根据题干指定 group。")
    return {key: targets[0][key] for key in ("kind", "number", "group")}


def owner_for(path, root, docs):
    title = fold(path.stem)
    stems = [(doc, fold(Path(doc).stem)) for doc in docs]
    ensure(all(title != stem for _, stem in stems), "与讲义同名，需检查是否整段录屏。")
    owners = [(doc, title[len(stem):]) for doc, stem in stems
              if title.startswith(stem) and SEPARATOR.match(title[len(stem):])]
    if path.parent != root and SUFFIX.search(path.parent.name):
        folder = fold(SUFFIX.sub("", path.parent.name))
        by_dir = [doc for doc, stem in stems if folder == stem]
        ensure(len(by_dir) == 1 and (not owners or [o[0] for o in owners] == by_dir),
               "逐题目录与讲义或视频前缀不一致。")
        if not owners:
            return by_dir[0], title
    if not owners and len(docs) == 1:
        return docs[0], title
    ensure(len(owners) == 1, "归属不唯一，需核对画面或讲义全名。")
    return owners[0]


def clip_number(title, rows):
    text = unicodedata.normalize("NFKC", title).strip()
    ensure(not re.search(r"\d\s*(?:-|–|—|~|至|到)\s*(?:例题?|T|第|练习题?)?\s*\d+\s*$", text, re.I),
           "疑似跨题录屏。")
    match = LABEL.search(text)
    ensure(match, "未确定末尾单题编号。")
    prefix = text[:match.start()]
    groups = GROUP.findall(prefix)
    ensure(len(groups) <= 1 and not re.search(r"录屏|录制|直播|整课|回放|原片|录像", prefix), "疑似录屏或分组不明。")
    label = ("例" if (match[1] or "").startswith("例") else "T") + str(int(match[2]))
    return number_in(rows, label, int(groups[0]) if groups else None)


def verified_clip(path, reviewed_sha=None):
    digest = video.sha256(path)
    if os.path.lexists(path.parent / ".gewu-video"):
        proof = video.receipt(path)
        inside(path.parent, proof.relative_to(path.parent).as_posix())
        # A folder may already have user-edited clips before our first cut
        # creates its receipt directory. Preserve these on repeat runs only
        # when the explicit plan or previously reviewed manifest pins them.
        if not proof.exists() and reviewed_sha == digest:
            return digest
        record = read_json(proof, 4096)
        ensure(isinstance(record, dict) and record.get("sha256") == digest, f"剪辑回执失效 {path.name}")
    return digest


def title_for(path):
    series = path.parent.name.strip()
    title = path.stem.strip()
    if (re.search(r"(?:20[0-9]{2}|高[一二三123]|选考|同步讲义)", series)
            and not re.search(r"20[0-9]{2}", title)
            and fold(series) not in fold(title)):
        return series + " · " + title
    return title



# Compare only the selected Word documents. The folder picker and the CLI
# share this pass so neither can discard a revision based on its file name.
def _scope(path):
    return tuple(re.findall(r"20[0-9]{2}|高[一二三123]|初[一二三123]|[春秋夏冬暑寒](?:季|学期|假|期)?|选考|同步|一轮|二轮",
                            path.parent.name + " " + path.stem))


def _location(path, roots):
    # Distinguish identical names under different branches without printing drive paths.
    return f"目录{roots[path.parent]} · {path.parent.name}/{path.name}"


def desktop_root(value):
    ensure(isinstance(value, str) and Path(value).is_absolute(), "请选择绝对目录。")
    path = Path(value)
    ensure(path.resolve() == path and path.is_dir() and not _link(path), "目录无效或为链接。")
    return path


def select_versions(folders, *, desktop=False, auto=False):
    from study_word_identity import identify
    groups, families, notices = defaultdict(list), {}, []
    expected, skip = {}, set()
    roots = {Path(f["folder"]): i for i, f in enumerate(folders, 1)}
    for folder in folders:
        root = Path(folder["folder"])
        ensure(root.is_absolute() and root.resolve() == root and root.is_dir(), "目录无效。")
        previous = {}
        try:
            local = folder["videos"] and ("videoFolder" not in folder or desktop_root(folder["videoFolder"]) == root)
            if not auto and (not desktop or local) and current_digest(root):
                previous = {v["file"]: v for v in read_json(root / MANIFEST)["lectures"]}
        except ERRORS:
            pass  # The normal scan will report/reject an invalid manifest.
        protected = set(folder.get("protectedDocuments", []))
        videos = [Path(v) for v in folder["videos"]]
        for name in dict.fromkeys(folder["documents"]):
            try:
                ensure("/" not in name and not name.startswith(("~$", ".")), "非正文")
                path = file_in(root, name, ".docx")
            except ERRORS:
                continue  # Leave validation and the reason to the normal parser.
            result = identify(path)
            if not result["contentKey"]:
                continue
            expected[path] = result["sha256"]
            saved = previous.get(name)
            known = bool(saved and saved.get("sha256") == result["sha256"])
            targeted = any(fold(SUFFIX.sub("", p.parent.name)) == fold(path.stem)
                           or (fold(p.stem).startswith(fold(path.stem)) and
                               SEPARATOR.match(fold(p.stem)[len(fold(path.stem)):])) for p in videos)
            groups[result["contentKey"]].append((path, name in protected or known, targeted, bool(videos), result))

    for key, copies in groups.items():
        # Prefer an eligible original over an answer-only appendix or a renamed copy.
        copies.sort(key=lambda x: (bool(SUPPLEMENT.search(x[0].stem)), not x[1], not x[2], not x[3],
                                   len(x[0].name), str(x[0]).casefold()))
        retained = []
        for path, protected, targeted, videos, result in copies:
            if retained:
                first = retained[0]
                reasons = []
                if protected:
                    reasons.append("自定义归属或已有清单")
                if _scope(path) and all(_scope(other) and _scope(other) != _scope(path) for other in retained):
                    reasons.append("年份、学期或年级不同")
                if targeted or (videos and all(other.parent != path.parent for other in retained)):
                    reasons.append("另有本目录视频需要匹配")
                if not reasons:
                    skip.add(path)
                    notices.append(dict(file=str(path), other=str(first), kind="duplicate",
                                        reason="内容重复，已跳过，保留" + _location(first, roots)))
                    continue
                notices.append(dict(file=str(path), other=str(first), kind="placement",
                                    reason="内容相同，因" + "、".join(reasons) + "分别保留，与" + _location(first, roots) + "共用同题"))
            retained.append(path)
            family = result.get("familyKey")
            if not family:
                continue
            other, old = families.setdefault(family, (path, result))
            if old["contentKey"] == key:
                continue
            before, after = old.get("parts", {}), result.get("parts", {})
            diff = [part for part in sorted(set(before) | set(after)) if before.get(part) != after.get(part)]
            why = "、".join(diff) + "有变化" if diff and before and after else "未能确认完全相同"
            notices.append(dict(file=str(path), other=str(other), kind="version", differences=diff,
                                reason="不同版本，分别保留。与" + _location(other, roots) + "相比，" + why))
    return skip, expected, notices


def check_selection(group, expected):
    for doc in group["lectures"]:
        path = Path(group["folder"]) / doc["file"]
        ensure(path not in expected or expected[path] == doc["sha256"], "版本比对后 Word 已变化，请重新扫描。")


def _link(path):
    return path.is_symlink() or bool(getattr(path.lstat(), "st_file_attributes", 0) & 0x400)


def discover(roots, recursive=True):
    """Bounded iterative walk. A generated clip directory is owned by its parent."""
    pending, seen, folders, warnings = list(reversed(roots)), set(), [], []
    pdfs = entries = skipped = 0
    while pending:
        root = pending.pop()
        if root in seen:
            continue
        seen.add(root)
        ensure(len(seen) <= 20000, "子目录过多，请分批扫描。")
        children, documents, movies = [], [], []
        try:
            if _link(root) or root.resolve() != root:
                skipped += 1
                continue
            for path in root.iterdir():
                entries += 1
                ensure(entries <= 250000, "目录项目过多，请分批扫描。")
                if path.name.startswith(("~$", ".")):
                    continue
                if _link(path):
                    skipped += 1
                    continue
                if path.is_dir():
                    if path.name == "逐题" or SUFFIX.search(path.name):
                        for clip in path.iterdir():
                            entries += 1
                            ensure(entries <= 250000, "目录项目过多，请分批扫描。")
                            if clip.suffix.lower() == ".mp4" and not _link(clip) and clip.is_file():
                                movies.append(clip.relative_to(root).as_posix())
                    elif recursive and path.name.casefold() not in {
                            "__pycache__", "node_modules", "$recycle.bin", "system volume information"}:
                        children.append(path)
                elif path.suffix.lower() == ".docx" and path.is_file():
                    documents.append(path.name)
                elif path.suffix.lower() == ".pdf":
                    pdfs += 1
                elif path.suffix.lower() == ".mp4" and path.is_file():
                    movies.append(path.name)
        except OSError:
            warnings.append(dict(folder=str(root), reason="目录无法完整读取，已跳过"))
            continue
        pending.extend(sorted(children, key=lambda p: fold(p.name), reverse=True))
        if documents:
            ensure(len(documents) <= 128 and len(movies) <= 2500, "单个目录文件过多，请分批处理。")
            folders.append(dict(folder=str(root), documents=sorted(documents, key=fold), videos=movies))
            ensure(len(folders) <= 512 and sum(len(f["documents"]) for f in folders) <= 2048,
                   "本次资料较多，请按子目录分批扫描。")
    return folders, dict(directories=len(seen), ignoredPDF=pdfs, skippedLinks=skipped, warnings=warnings)

def scan(root, questions=False, skip=()):
    drafts, docs, names, review, summaries = {}, {}, [], [], []
    movies, ignored = [], 0
    previous = {}
    try:
        if current_digest(root):
            previous = {doc["file"]: doc for doc in read_json(root / MANIFEST)["lectures"]}
    except ERRORS as exc:
        review.append(dict(file=MANIFEST, reason=str(exc)))
    for path in sorted(root.iterdir(), key=lambda p: fold(p.name)):
        if path.name.startswith(("~$", ".")):
            continue
        if path.suffix.lower() == ".docx":
            if path in skip:
                continue
            try:
                kind = source_type(root, path.name)
                if kind in ("topic", "exam"):
                    drafts[path.name] = solution_book(root, path.name, kind)
                    summaries.append(dict(file=path.name, sourceType=kind, solutionsOnly=True))
                    continue
                names.append(path.name)
                sha, rows, warnings = book(root, path.name)
                docs[path.name] = rows
                saved = previous.get(path.name, {})
                title = saved["lecture"] if saved.get("sha256") == sha else title_for(path)
                drafts[path.name] = dict(file=path.name, lecture=title, sha256=sha, videos=[], sources=[])
                summary = dict(file=path.name, questions=len(rows), warnings=warnings,
                               groups=max(q["group"] for q in rows))
                if questions:
                    summary["items"] = [dict(label=label_of(q), group=q["group"], stem=q["stem"][:100]) for q in rows]
                summaries.append(summary)
            except ERRORS as exc:
                review.append(dict(file=path.name, reason=str(exc)))
        elif path.suffix.lower() == ".mp4":
            movies.append(path)
        elif path.name == "逐题" or SUFFIX.search(path.name):
            try:
                folder = inside(root, path.name)
                movies.extend(p for p in sorted(folder.iterdir(), key=lambda p: fold(p.name))
                              if p.suffix.lower() == ".mp4" and not p.name.startswith("."))
            except ERRORS as exc:
                review.append(dict(file=path.name, reason=str(exc)))
        else:
            ignored += 1
    # Keep reviewed placements when Word and video hashes still agree.
    # Never silently transfer a clip at the same number after an edit.
    prior = {fold(v["file"]): (name, v) for name, doc in previous.items() for v in doc["videos"]}
    proposals = defaultdict(list)
    seen = set()
    for path in movies:
        name = path.relative_to(root).as_posix()
        seen.add(fold(name))
        try:
            file_in(root, name, ".mp4")
            if fold(name) in prior:
                doc, q = prior[fold(name)]
                ensure(doc in drafts and drafts[doc]["sha256"] == previous[doc]["sha256"],
                       "讲义已更新，需按新题干重新确认视频。")
                number_in(docs[doc], label_of(q), q["group"])
            else:
                doc, tail = owner_for(path, root, names)
                ensure(doc in docs, "目标讲义无法导入。")
                q = clip_number(tail, docs[doc])
            proposals[doc, label_of(q), q["group"]].append(name)
        except ERRORS as exc:
            review.append(dict(file=name, reason=str(exc)))
    for key in sorted(prior.keys() - seen):
        review.append(dict(file=prior[key][1]["file"], reason="上次清单中的视频不在本轮扫描范围。"))
    for (doc, label, group), files in proposals.items():
        if len(files) > 1:
            review.extend(dict(file=name, reason=f"{doc} 第{group}组 {label} 有多个候选视频。") for name in files)
            continue
        name = files[0]
        try:
            reviewed = prior[fold(name)][1]["sha256"] if fold(name) in prior else None
            sha = verified_clip(file_in(root, name, ".mp4"), reviewed)
            ensure(not reviewed or sha == reviewed,
                   "上次清单中的视频内容已变化，请重新确认。")
            drafts[doc]["videos"].append(dict(file=name, sha256=sha, label=label, group=group))
        except ERRORS as exc:
            review.append(dict(file=name, reason=str(exc)))
    return (dict(folder=str(root), lectures=list(drafts.values())),
            dict(folder=str(root), lectures=summaries, review=review, ignored=ignored))


def current_digest(root, *, locked=False):
    manifest = inside(root, MANIFEST)
    if not manifest.exists():
        return None
    if not locked:  # Windows forbids rereading the byte held by writer_lock.
        marker = inside(root, f"{STATE}/writer.lock")
        ensure(marker.is_file() and marker.stat().st_size == len(MAGIC) and marker.read_bytes() == MAGIC,
               f"{MANIFEST} 已存在且无法确认归属，已保留。")
    hashes = read_json(inside(root, f"{STATE}/owned.json"), 1024)
    ensure(manifest.stat().st_size <= MAX_JSON, "现有清单过大，已保留。")
    digest = video.sha256(manifest)
    ensure(isinstance(hashes, list) and digest in hashes, f"{MANIFEST} 已被修改，已保留。")
    return digest


def publish(root, digest, payload):
    state = inside(root, STATE)
    manifest = root / MANIFEST
    new = hashlib.sha256(payload).hexdigest()
    video.check_space(root, len(payload) + MAX_JSON + 4096)
    with video.writer_lock(state, MAGIC):
        current = current_digest(root, locked=True)
        if current == new:
            return "unchanged"
        ensure(current == digest, "其他任务已更新该目录，请重新预演。")
        stage = inside(root, f"{STATE}/writing.tmp")

        def replace(path, data):
            with stage.open("xb") as out:
                out.write(data)
                out.flush()
                os.fsync(out.fileno())
            os.replace(stage, path)

        stage.unlink(missing_ok=True)
        try:
            if current:
                replace(inside(root, f"{STATE}/previous.json"), manifest.read_bytes())
            # Record both digests first, so an interrupted atomic replacement
            # leaves either the old manifest or a complete new one reusable.
            replace(inside(root, f"{STATE}/owned.json"), encoded([current, new]))
            if current:
                ensure(video.sha256(manifest) == current, "清单发生变化，请重新预演。")
                replace(manifest, payload)
            else:
                with stage.open("xb") as out:
                    out.write(payload)
                    out.flush()
                    os.fsync(out.fileno())
                if os.name == "nt":
                    os.rename(stage, manifest)
                else:
                    os.link(stage, manifest)
        finally:
            stage.unlink(missing_ok=True)
    return "written"


def prepare(root, books, assigned, sources, *, video_folder=None, desktop=False, auto=False):
    ensure(isinstance(books, list) and 1 <= len(books) <= 128, "每个目录需选择 1 至 128 份讲义。")
    manifest = dict(version=1, lectures=[])
    cuts, used, originals = [], set(), {}
    video_root = root if video_folder is None else video_folder
    # A persisted manifest resolves every file against one folder. Never mix
    # another folder's clips into it or clear it during a Word-only import.
    transient = desktop and (auto or video_root != root or not any(
        isinstance(item, dict) and (item.get("videos") or item.get("sources")) for item in books))
    old = None
    if not transient:
        inside(root, STATE)
        old = current_digest(root)

    for item in books:
        schema(item, ("file", "lecture", "sha256"), ("videos", "sources", "sourceType"))
        name, title = item["file"], item["lecture"]
        ensure(isinstance(title, str) and title and len(title.encode("utf-16-le")) <= 480
               and title == title.strip() and title not in (".", "..") and not re.match("[A-Za-z]:", title)
               and not re.search(r"[\\/\x00-\x1f\x7f-\x9f\u2028\u2029]", title),
               "请填写完整的讲义与专题名称，最多 240 字。")
        kind = item.get("sourceType", "lecture")
        if kind != "lecture":
            sha = solution_book(root, name, kind)["sha256"]
        else:
            sha, rows, _ = book(root, name)
        ensure(sha == item["sha256"], f"讲义内容已变化，请重新匹配 {name}")
        ensure(fold(name) not in used, f"同一讲义只应出现一次 {name}")
        used.add(fold(name))
        originals[root, root / name] = video.identity(root / name)
        clips = []
        manifest["lectures"].append(dict(file=name, lecture=title, sha256=sha, videos=clips))
        items, recordings = item.get("videos", []), item.get("sources", [])
        ensure(isinstance(items, list) and isinstance(recordings, list), "videos 和 sources 应为数组。")
        if kind != "lecture":
            manifest["lectures"][-1]["sourceType"] = kind
            if not items and not recordings:
                continue
            ensure(auto, "题集和试卷仅用于补解析，不能绑定视频。")
            rows = solution_rows(root, name, kind)
            ensure(video.sha256(root / name) == sha, "核对试卷或题集时文件发生变化。")
        numbers = set()

        def assign(media_root, target, q, fingerprint):
            relative = target.relative_to(media_root).as_posix()
            key = (q["group"], label_of(q))
            ensure(key not in numbers, f"{name} 第{key[0]}组 {key[1]} 重复分配视频。")
            key_path = fold(str(target))
            ensure(key_path not in assigned and key_path not in sources, f"同一视频不能重复使用 {relative}")
            numbers.add(key)
            assigned.add(key_path)
            record = dict(file=relative, sha256=fingerprint, **q)
            if auto:
                record["videoFolder"] = str(media_root)
            clips.append(record)
            return record

        for entry in items:
            schema(entry, ("file", "sha256", "label") + (("videoFolder",) if auto else ()), ("group",))
            media_root = desktop_root(entry["videoFolder"]) if auto else video_root
            q = number_in(rows, entry["label"], entry.get("group"))
            path = file_in(media_root, entry["file"], ".mp4")
            originals[media_root, path] = video.identity(path)
            ensure(verified_clip(path, entry["sha256"]) == entry["sha256"], f"成片已改变 {path.name}")
            video.probe(path)
            assign(media_root, path, q, entry["sha256"])

        for recording in recordings:
            schema(recording, ("file", "sourceSha256", "clips") + (("videoFolder",) if auto else ()))
            media_root = desktop_root(recording["videoFolder"]) if auto else video_root
            src = file_in(media_root, recording["file"], ".mp4")
            key_path = fold(str(src))
            ensure(key_path not in assigned, f"同一视频不能既当原片又当成片 {src.name}")
            ensure(isinstance(recording["clips"], list) and 1 <= len(recording["clips"]) <= 500,
                   f"原片请提供 1 至 500 个剪辑项 {src.name}")
            originals[media_root, src] = video.identity(src)
            # A cross-folder recording may contain identically named handouts
            # with different source numbers or content. Keep cuts disjoint.
            suffix = "-" + sha[:12] if auto else ""
            parent = inside(media_root, Path(name).stem + suffix + "（逐题）")
            ensure(not parent.exists() or parent.is_dir(), "成片目录已被占用。")
            inside(parent, ".gewu-video")
            info = video.probe(src)
            plan = dict(sourceSha256=recording["sourceSha256"], clips=[])
            targets = []
            for c in recording["clips"]:
                schema(c, ("label", "ranges"), ("group", "freezeAt"))
                target = number_in(rows, c["label"], c.get("group"))
                targets.append(target)
                plan["clips"].append({**c, "group": target["group"]})
            preview = video.split(src, info, plan, parent)
            records = []
            for clip, q in zip(preview["clips"], targets):
                target = inside(parent, clip["file"])
                records.append(assign(media_root, target, q, clip.get("sha256", "0" * 64)))
                sources[key_path].extend(clip["ranges"])
            cuts.append((media_root, src, info, plan, parent, records))
        ensure(len(clips) <= 500, f"{name} 超出 500 个成片。")
    encoded(manifest)  # Check final size before cutting anything.
    return dict(root=root, manifest=manifest, old=old, cuts=cuts, originals=originals,
                video_folder=video_folder, transient=transient, auto=auto)


def apply_folder(job, apply):
    root, manifest = job["root"], job["manifest"]
    video_root = job["video_folder"] or root
    created = reused = 0
    if apply:
        for media_root, src, info, plan, parent, records in job["cuts"]:
            inside(media_root, parent.name)
            inside(media_root, src.relative_to(media_root).as_posix())
            inside(parent, ".gewu-video")
            result = video.split(src, info, plan, parent, apply=True)
            for record, clip in zip(records, result["clips"]):
                record["sha256"] = clip["sha256"]
                created += clip["status"] == "created"
                reused += clip["status"] == "reused"
        for (owner, path), expected in job["originals"].items():
            inside(owner, path.relative_to(owner).as_posix())
            ensure(video.identity(path) == expected, f"处理期间原件发生变化 {path.name}")
        status = "prepared" if job["transient"] else publish(root, job["old"], encoded(manifest))
    else:
        status = "preview"
    result = dict(folder=str(root), status=status, lectures=len(manifest["lectures"]),
                  videos=sum(len(doc["videos"]) for doc in manifest["lectures"]),
                  targets=[dict(file=doc["file"], videos=[v["file"] for v in doc["videos"]])
                           for doc in manifest["lectures"]], created=created, reused=reused)
    if job["video_folder"] is not None:
        result["videoFolder"] = str(video_root)
    if job["auto"]:
        result["auto"] = True
    if job["transient"] and apply:
        result["manifest"] = manifest
    return result


def build(roots, plan, apply=False, *, desktop=False):
    schema(plan, ("version", "folders"))
    ensure(type(plan["version"]) is int and plan["version"] == 1 and isinstance(plan["folders"], list),
           "批次计划应为 version 1，folders 应为数组。")
    folders = {}
    for group in plan["folders"]:
        # The desktop validates both roots against the user's picker selection.
        # CLI plans have no authority to introduce additional roots.
        schema(group, ("folder", "lectures"), ("videoFolder", "auto") if desktop else ())
        ensure("auto" not in group or (group["auto"] is True and "videoFolder" not in group), "自动批次目录格式无效。")
        ensure(isinstance(group["folder"], str) and Path(group["folder"]).is_absolute(), "计划需使用绝对目录。")
        root = desktop_root(group["folder"]) if desktop else Path(group["folder"]).resolve()
        ensure(root in roots and root not in folders, "计划含重复目录或未指定的目录。")
        folders[root] = group
    ensure(set(folders) == set(roots), "命令和计划的目录必须完全一致。")
    sources, assigned = defaultdict(list), set()
    jobs = []
    for root in roots:
        group = folders[root]
        video_folder = desktop_root(group["videoFolder"]) if "videoFolder" in group else None
        jobs.append(prepare(root, group["lectures"], assigned, sources, video_folder=video_folder, desktop=desktop,
                            auto=group.get("auto", False)))
    for name, ranges in sources.items():
        ordered = sorted(ranges)
        ensure(all(a[1] <= b[0] for a, b in zip(ordered, ordered[1:])), f"原片在不同讲义中存在重叠区间 {name}")
    result = []
    for job in jobs:
        result.append(apply_folder(job, apply))
        if apply:
            print(json.dumps({k: v for k, v in result[-1].items() if k not in ("targets", "manifest")},
                             ensure_ascii=False), file=sys.stderr)
    return dict(ok=True, applied=apply, folders=result)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    actions = parser.add_subparsers(dest="command", required=True)
    inspect = actions.add_parser("scan")
    inspect.add_argument("folders", nargs="+", type=Path)
    inspect.add_argument("--taxonomy", type=Path, help="物理模型和解题方法的只读 JSON 快照")
    inspect.add_argument("--no-recursive", action="store_true", help="仅清点当前目录")
    view = inspect.add_mutually_exclusive_group()
    view.add_argument("--draft", action="store_true")
    view.add_argument("--questions", action="store_true")
    prepare_batch = actions.add_parser("build")
    prepare_batch.add_argument("folders", nargs="+", type=Path)
    prepare_batch.add_argument("--plan", required=True, type=Path)
    prepare_batch.add_argument("--apply", action="store_true")
    prepare_batch.add_argument("--recursive", action="store_true", help="核对清单中的子目录属于指定根目录")
    args = parser.parse_args(argv)
    ensure(all(root.is_dir() and not _link(root) for root in args.folders), "请检查指定文件夹是否可用，不能选择链接。")
    roots = list(dict.fromkeys(root.resolve() for root in args.folders))
    if args.command == "build":
        plan = read_json(args.plan)
        if args.recursive:
            candidates, _ = discover(roots)
            allowed = {Path(f["folder"]) for f in candidates}
            roots = [Path(f["folder"]) for f in plan["folders"]]
            ensure(roots and all(r in allowed and r.resolve() == r for r in roots),
                   "清单目录不在本轮递归扫描范围内。")
        return build(roots, plan, args.apply)
    selected, discovery = discover(roots, not args.no_recursive)
    skip, expected, versions = select_versions(selected)
    draft, details = dict(version=1, folders=[]), []
    for spec in selected:
        root = Path(spec["folder"])
        folder, report = scan(root, args.questions, skip)
        check_selection(folder, expected)
        if folder["lectures"]:
            draft["folders"].append(folder)
        details.append(report)
    if args.draft:
        return draft
    # Also check command-line Skill runs. The local scanner never calls a model.
    from study_proofread import Proofreader
    from study_solution_source import read_questions
    checker = Proofreader()
    for folder in draft["folders"]:
        for document in folder["lectures"]:
            try:
                file = file_in(Path(folder["folder"]), document["file"], ".docx")
                rows = read_questions(file, document.get("sourceType", "lecture"))
                ensure(video.sha256(file) == document["sha256"], "文件发生变化。")
                checker.check(document["file"], rows)
            except ERRORS:
                checker.report["truncated"] = True
    import study_taxonomy
    catalog = read_json(args.taxonomy, 8*1024**2) if args.taxonomy else {}
    return dict(draft=draft, details=details, discovery=discovery, versions=versions, proofreading=checker.report,
                taxonomy=study_taxonomy.analyze_plan(draft["folders"], catalog))


if __name__ == "__main__":
    try:
        sys.stdout.buffer.write(encoded(main()) + b"\n")
    except ERRORS as exc:
        print(json.dumps(dict(ok=False, reason=str(exc)), ensure_ascii=False), file=sys.stderr)
        sys.exit(1)
