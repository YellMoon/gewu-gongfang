"""Local end-to-end coverage. No network, credentials or private lecture material."""
import contextlib
import io
import json
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

import study_batch as batch
import study_video as video

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "modules/question-bank/parsers/tests"))
from test_parse_study_lecture import BASE, NS, num, p


def make_book(root, name, repeat=False, empty=False):
    source = root / name
    text = "" if empty else (p("求图中滑块的速度", 10, 0) + p("测量小车质量", 20, 0)
                             + p("测量匀速直线运动的速度", 20, 0))
    if repeat:
        text += p("求第二组小车的速度", 11, 0)
    with zipfile.ZipFile(source, "w") as archive:
        archive.writestr("word/document.xml", f"<w:document {NS}><w:body>{text}</w:body></w:document>")
        archive.writestr("word/numbering.xml", f"<w:numbering {NS}>{BASE}{num(11, 1)}</w:numbering>")
    return source


def movie(path, pitch=300):
    video.capture("-f", "lavfi", "-i", "testsrc2=duration=4:size=160x90:rate=10",
                  "-f", "lavfi", "-i", f"sine=frequency={pitch}:duration=4",
                  "-c:v", "libx264", "-c:a", "aac", "-n", path)
    return path


def source(path, *clips):
    return dict(file=path.name, sourceSha256=video.sha256(path), clips=list(clips))


def clip(label, start, end, group=1):
    return dict(label=label, ranges=[[start, end]], group=group)


class Batch(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parent)
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.a = self.root / "2025 秋"
        self.b = self.root / "2026 届"
        self.a.mkdir()
        self.b.mkdir()
        self.momentum = make_book(self.a, "专题1 动量.docx", repeat=True)
        self.energy = make_book(self.a, "专题2 机械能.DOCX")
        make_book(self.b, "动量.docx")

    def scan(self):
        return batch.main(["scan", str(self.a), str(self.b), str(self.a), "--questions"])

    def write(self, plan, apply=True):
        path = self.root / "批次计划.json"
        path.write_text(json.dumps(plan, ensure_ascii=False), encoding="utf-8")
        with contextlib.redirect_stderr(io.StringIO()):
            return batch.main(["build", str(self.a), str(self.b), "--plan", str(path)]
                              + (["--apply"] if apply else []))

    def test_desktop_separate_recording_root_and_idempotent_cuts(self):
        raw = movie(self.b / "整课.mp4")
        (self.a / raw.name).write_bytes(b"must not be read")
        saved = self.a / batch.MANIFEST
        saved.write_bytes(b"untouched")
        doc = dict(file=self.energy.name, lecture=batch.title_for(self.energy), sha256=video.sha256(self.energy),
                   sources=[source(raw, clip("例1", 0, 2), clip("T1", 2, 4))])
        group = dict(folder=str(self.a), videoFolder=str(self.b), lectures=[doc])
        plan = dict(version=1, folders=[group])
        with self.assertRaisesRegex(ValueError, "计划字段"):
            batch.build([self.a], plan, True)
        with contextlib.redirect_stderr(io.StringIO()), patch.object(batch, "current_digest", side_effect=AssertionError):
            built = batch.build([self.a], plan, True, desktop=True)["folders"][0]
            replay = batch.build([self.a], plan, True, desktop=True)["folders"][0]
        self.assertEqual((built["created"], replay["reused"]), (2, 2))
        self.assertEqual(built["manifest"], replay["manifest"])
        self.assertEqual(built["videoFolder"], str(self.b))
        entry = built["manifest"]["lectures"][0]
        self.assertEqual(entry["lecture"], "2025 秋 · 专题2 机械能")
        self.assertEqual(built["targets"][0]["videos"], [item["file"] for item in entry["videos"]])
        for item in entry["videos"]:
            self.assertEqual(video.sha256(self.b / item["file"]), item["sha256"])
            self.assertFalse((self.a / item["file"]).parent.exists())
        self.assertEqual(saved.read_bytes(), b"untouched")
        self.assertFalse((self.b / batch.MANIFEST).exists())
        for invalid in ("..", None, str(self.a / ".." / self.b.name), str(raw)):
            with self.assertRaises(ValueError):
                batch.build([self.a], dict(version=1, folders=[dict(group, videoFolder=invalid)]), desktop=True)
        doc["sources"][0]["file"] = "../2025 秋/整课.mp4"
        with self.assertRaisesRegex(ValueError, "路径无效"):
            batch.build([self.a], plan, desktop=True)

    def test_recursive_versions_and_authorized_roots(self):
        base = self.root / "课程资料"
        one = base / "讲义" / "动量"
        second = base / "备份" / "副本"
        changed = base / "更新" / "动量"
        for folder in (one, second, changed):
            folder.mkdir(parents=True)
        first = make_book(one, "动量.docx")
        duplicate = second / "动量 - 副本.docx"
        duplicate.write_bytes(first.read_bytes())
        revised = make_book(changed, "动量（修订版）.docx", repeat=True)
        (one / "动量.pdf").write_bytes(b"never parse")
        (base / "only.PDF").write_bytes(b"never parse")
        (base / "~$test.docx").write_bytes(b"ignored")
        self.assertEqual(batch.main(["scan", str(base), "--no-recursive"])["draft"]["folders"], [])
        result = batch.main(["scan", str(base), str(one), "--questions"])
        self.assertEqual(result["discovery"]["ignoredPDF"], 2)
        self.assertEqual(result["proofreading"]["checked"], 7)
        reports = {i["kind"]: i for i in result["versions"]}
        self.assertEqual(Path(reports["duplicate"]["file"]), duplicate)
        self.assertIn("正文与公式", reports["version"]["differences"])
        self.assertEqual({Path(f["folder"]) for f in result["draft"]["folders"]}, {one, changed})
        path = self.root / "draft.json"
        path.write_bytes(batch.encoded(result["draft"]))
        args = ["build", str(base), "--recursive", "--plan", str(path)]
        self.assertEqual(len(batch.main(args)["folders"]), 2)
        self.assertFalse((one / batch.MANIFEST).exists())
        before = result["draft"]["folders"][0]["folder"]
        result["draft"]["folders"][0]["folder"] = str(self.a)
        path.write_bytes(batch.encoded(result["draft"]))
        with self.assertRaisesRegex(ValueError, "扫描范围"):
            batch.main(args)
        self.assertNotEqual(str(self.a), before)
        self.assertEqual(first.read_bytes(), duplicate.read_bytes())
        self.assertTrue(revised.exists())

    def test_desktop_protects_video_placements_and_keeps_changed_versions(self):
        import study_codex
        dirs = [self.root / name for name in ("资料甲", "资料乙", "资料丙")]
        for root in dirs:
            root.mkdir()
        first = make_book(dirs[0], "专题.docx")
        (dirs[1] / "专题-副本.docx").write_bytes(first.read_bytes())
        make_book(dirs[2], "专题-新版.docx", repeat=True)
        specs = [dict(folder=str(root), documents=[next(root.glob("*.docx")).name], videos=[]) for root in dirs]
        result = study_codex.plan(dict(folders=specs))
        self.assertEqual(len(result["plan"]["folders"]), 2)
        self.assertEqual(result["proofreading"]["checked"], 7)
        self.assertTrue(any("内容重复" in s for s in result["review"]))
        self.assertTrue(any("不同版本" in s for s in result["review"]))
        for spec in specs[:2]:
            spec["protectedDocuments"] = spec["documents"]
        protected = study_codex.plan(dict(folders=specs))
        self.assertEqual(len(protected["plan"]["folders"]), 3)
        for spec in specs[:2]:
            del spec["protectedDocuments"]
            spec["videos"] = ["1.mp4"]
        skip, _, notices = batch.select_versions(specs)
        self.assertFalse(skip)
        self.assertIn("placement", {n["kind"] for n in notices})
        specs[0]["videos"] = []
        self.assertEqual(batch.select_versions(specs)[0], {first})
        _, expected, _ = batch.select_versions(specs)
        make_book(dirs[2], "专题-新版.docx", repeat=False)
        with self.assertRaisesRegex(ValueError, "版本比对后"):
            batch.check_selection(batch.scan(dirs[2])[0], expected)

    def test_scan_filters_unrelated_and_ambiguous_files(self):
        make_book(self.a, "讲义（参考答案）.docx")
        make_book(self.a, "随笔.docx", empty=True)
        (self.a / "~$锁.docx").write_bytes(b"ignore")
        (self.a / "笔记.txt").write_bytes(b"ignore")
        (self.a / "坏文件.docx").write_bytes(b"oops")
        sibling = self.a / "专题2 机械能（逐题）"
        sibling.mkdir()
        for name in ["专题1 动量-第２组-例1.mp4", "专题1 动量-例1.mp4", "1.mp4", "专题1 动量-录屏2.mp4",
                     "专题2 机械能-T1-T2.mp4", "专题1 动量-1.mp4", "专题1 动量-T1.mp4"]:
            (self.a / name).write_bytes(b"clip")
        (sibling / "例1.mp4").write_bytes(b"clip")
        (sibling / "专题1 动量-2.mp4").write_bytes(b"wrong")
        result = self.scan()
        a, b = result["draft"]["folders"]
        self.assertEqual([q["file"] for q in a["lectures"]], [self.momentum.name, self.energy.name])
        self.assertEqual([v["file"] for doc in a["lectures"] for v in doc["videos"]],
                         ["专题1 动量-第２组-例1.mp4", "专题2 机械能（逐题）/例1.mp4"])
        self.assertEqual(a["lectures"][0]["videos"][0]["group"], 2)
        self.assertEqual(len(b["lectures"]), 1)
        self.assertEqual(b["lectures"][0]["lecture"], "2026 届 · 动量")
        # The answer appendix in this fixture is a byte-for-byte copy.
        # It is now accounted for as a duplicate rather than an unreadable source.
        self.assertEqual(len(result["details"][0]["review"]), 9)
        self.assertTrue(any(v["kind"] == "duplicate" and Path(v["file"]).name == "讲义（参考答案）.docx"
                            for v in result["versions"]))
        self.assertEqual(result["details"][0]["ignored"], 1)
        self.assertEqual(result["details"][0]["lectures"][0]["items"][-1]["group"], 2)
        self.assertFalse((self.a / batch.MANIFEST).exists())
        run = subprocess.run([sys.executable, "-B", "-X", "utf8", batch.__file__, "scan", str(self.a),
                              str(self.b), "--draft"], capture_output=True, check=True)
        self.assertEqual(json.loads(run.stdout), result["draft"])

    def test_manifest_is_atomic_and_refuses_foreign_or_manually_changed_data(self):
        plan = self.scan()["draft"]
        dest = self.a / batch.MANIFEST
        dest.write_bytes(b"foreign")
        with self.assertRaisesRegex(ValueError, "归属"):
            self.write(plan)
        self.assertEqual(dest.read_bytes(), b"foreign")
        dest.unlink()
        with patch.object(video.shutil, "disk_usage") as usage:
            usage.return_value.free = 1
            usage.return_value.total = 1000
            with self.assertRaisesRegex(ValueError, "不足"):
                self.write(plan)
            self.assertFalse(dest.exists())
        self.write(plan)
        saved = dest.read_bytes()
        plan["folders"][0]["lectures"][0]["lecture"] = "2025年秋季高二同步讲义 · 动量专题"
        self.write(plan)
        self.assertEqual((self.a / batch.STATE / "previous.json").read_bytes(), saved)
        self.assertEqual(json.loads(dest.read_bytes())["lectures"][0]["lecture"], "2025年秋季高二同步讲义 · 动量专题")
        dest.write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "修改"):
            self.write(plan)
        self.assertEqual(dest.read_bytes(), b"changed")

    def test_plan_is_whitelisted_and_preflight_covers_all_roots(self):
        plan = self.scan()["draft"]
        b = plan["folders"][1]["lectures"][0]
        for name in ("../foo.mp4", "a/../../b.mp4", "c:\\movie.mp4", "foo.mp4:Zone.Identifier", "/etc/a.mp4"):
            b["videos"] = [dict(file=name, sha256="a"*64, label="1")]
            with self.assertRaisesRegex(ValueError, "路径"):
                self.write(plan)
        b["videos"] = []
        b["sha256"] = "b"*64
        with self.assertRaisesRegex(ValueError, "讲义内容"):
            self.write(plan)
        self.assertFalse((self.a / batch.MANIFEST).exists())
        plan["folders"][1]["folder"] = str(self.root)
        with self.assertRaisesRegex(ValueError, "未指定"):
            self.write(plan)

    def test_split_reuse_and_validate_more_than_one_book_and_recording(self):
        s1 = movie(self.a / "课堂录屏1.mp4")
        s2 = movie(self.a / "课堂录屏2.mp4", 200)
        ready = movie(self.b / "前缀-1.mp4", 100)
        plan = self.scan()["draft"]
        first, second = plan["folders"][0]["lectures"]
        first["sources"] = [source(s1, clip("例1", 0, 1), clip("例1", 1, 2, 2)),
                            source(s2, clip("T1", 0, 1))]
        second["sources"] = [source(s1, clip("2", 1.5, 3))]
        with self.assertRaisesRegex(ValueError, "重叠"):
            self.write(plan)
        self.assertFalse((self.a / batch.MANIFEST).exists())
        second["sources"][0]["clips"][0]["ranges"] = [[2, 3]]
        preview = self.write(plan, False)
        self.assertEqual([r["videos"] for r in preview["folders"]], [4, 1])
        self.assertFalse((self.a / batch.MANIFEST).exists())
        self.assertFalse((self.a / "专题1 动量（逐题）").exists())
        result = self.write(plan)
        self.assertEqual(result["folders"][0]["created"], 4)
        manifest = self.a / batch.MANIFEST
        records = batch.read_json(manifest)["lectures"]
        self.assertEqual([item["group"] for item in records[0]["videos"]], [1, 2, 1])
        self.assertEqual([item["kind"] for item in records[0]["videos"]], ["example", "example", "exercise"])
        for doc in records:
            for item in doc["videos"]:
                self.assertEqual(video.sha256(self.a / item["file"]), item["sha256"])
        self.assertEqual(video.sha256(ready), batch.read_json(self.b / batch.MANIFEST)["lectures"][0]["videos"][0]["sha256"])
        before = video.identity(manifest)
        with patch.object(video, "encode", side_effect=AssertionError):
            retry = self.write(plan)
        self.assertEqual(retry["folders"][0]["reused"], 4)
        self.assertEqual(retry["folders"][0]["status"], "unchanged")
        self.assertEqual(before, video.identity(manifest))
        scanned = self.scan()
        self.assertEqual([len(d["videos"]) for d in scanned["draft"]["folders"][0]["lectures"]], [3, 1])
        self.check_desktop()
        first["sources"][0]["clips"][0].pop("group")
        with self.assertRaisesRegex(ValueError, "重号"):
            self.write(plan)
        self.assertEqual(before, video.identity(manifest))

        make_book(self.a, self.momentum.name, repeat=False)
        changed = self.scan()
        self.assertEqual(changed["draft"]["folders"][0]["lectures"][0]["videos"], [])
        self.assertTrue(any("讲义已更新" in v["reason"] for v in changed["details"][0]["review"]))

    def check_desktop(self):
        project = Path(__file__).resolve().parents[1]
        js = """
const {readList,openBook}=require('./public/studyLectureBatch');
const {createHash}=require('node:crypto');
const fs=require('node:fs');
const assert=require('node:assert/strict');
(async()=>{
  const books=[];
  for (const folder of process.argv.slice(1)) {
    for (const row of await readList(folder)) {
      books.push(row.view.videoCount);
      if (fs.existsSync('runtime/python/python.exe')) {
        const result=await openBook(row,process.cwd());
        assert.equal(result.ids.size,row.view.videoCount);
        for(const clip of result.ids.values())
          assert.equal(createHash('sha256').update(fs.readFileSync(clip.file)).digest('hex'),clip.digest);
      }
    }
  }
  assert.deepEqual(books,[3,1,1]);
})().catch(e=>{console.error(e);process.exitCode=1});
"""
        subprocess.run(["node", "-e", js, str(self.a), str(self.b)], check=True, cwd=project)

    def test_new_cut_can_share_directory_with_user_edited_file(self):
        folder = self.a / "专题1 动量（逐题）"
        folder.mkdir()
        ready = movie(folder / "练习2.mp4")
        raw = movie(self.a / "原片.mp4")
        plan = self.scan()["draft"]
        first = plan["folders"][0]["lectures"][0]
        first["sources"] = [source(raw, clip("例1", 0, 1))]
        self.assertEqual(first["videos"][0]["sha256"], video.sha256(ready))
        self.write(plan)
        self.assertEqual(self.write(plan)["folders"][0]["status"], "unchanged")
        self.assertEqual(len(self.scan()["draft"]["folders"][0]["lectures"][0]["videos"]), 2)

    def test_same_clip_or_destination_cannot_be_used_twice(self):
        ready = movie(self.a / "成片.mp4")
        plan = self.scan()["draft"]
        one, two = plan["folders"][0]["lectures"]
        record = dict(file=ready.name, sha256=video.sha256(ready), label="T1")
        one["videos"] = [record]
        two["videos"] = [record]
        with self.assertRaisesRegex(ValueError, "重复使用"):
            self.write(plan)
        two["videos"].clear()
        one["videos"].append(record)
        with self.assertRaisesRegex(ValueError, "重复分配"):
            self.write(plan)
        one["videos"].pop()
        ready.write_bytes(b"replaced")
        with self.assertRaisesRegex(ValueError, "已改变"):
            self.write(plan)
        self.assertFalse((self.a / batch.MANIFEST).exists())


if __name__ == "__main__":
    unittest.main()
