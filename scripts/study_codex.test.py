"""Exercise a real mock subprocess and FFmpeg. Never start the actual Codex CLI."""
import contextlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch
import zipfile

import study_codex as local
import study_video as video

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "modules/question-bank/parsers/tests"))
from test_parse_study_lecture import BASE, NS, p

A = "求光滑斜面上木块的加速度"
B = "测量通过小灯泡的电流大小"


def lecture(path, text):
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("word/document.xml", f"<w:document {NS}><w:body>{p(text, 20, 0)}</w:body></w:document>")
        archive.writestr("word/numbering.xml", f"<w:numbering {NS}>{BASE}</w:numbering>")


def movie(path, split=False):
    source = "color=black:size=320x180:rate=10:duration=8"
    if split:
        source += ",drawbox=x=0:y=0:w=iw:h=ih:color=white:t=fill:enable='gte(t,4)'"
    video.capture("-f", "lavfi", "-i", source, "-f", "lavfi", "-i", "sine=frequency=440:duration=8",
                  "-af", "volume=enable='between(t,3.4,4.6)':volume=0", "-c:v", "libx264",
                  "-c:a", "aac", "-n", path)


CLI = """
import json,os,sys
from pathlib import Path
args=sys.argv[1:]
if args==['login','status']: sys.exit(0)
assert args[0]=='exec' and args[-1]=='-'
assert args[args.index('--sandbox')+1]=='read-only'
assert '--ignore-user-config' in args and '--ignore-rules' not in args and '--ephemeral' in args
assert '--no-read-memories' in args and '--no-subagents' in args and '--skip-git-repo-check' in args
assert 'features.shell_tool=false' in args and 'features.plugins=false' in args
assert 'mcp_servers={}' in args and '--web-search' in args
assert 'OPENAI_API_KEY' not in os.environ and 'GEWU_FFMPEG' not in os.environ
assert not Path('AGENTS.md').exists()
assert json.loads(Path(args[args.index('--output-schema')+1]).read_bytes())['additionalProperties']==False
pages=[Path(args[i+1]) for i,arg in enumerate(args) if arg=='-i']
assert pages and all(p.is_file() and p.suffix=='.jpg' and not p.is_absolute() for p in pages)
text=sys.stdin.buffer.read().decode('utf8')
assert not any(w in text for w in ('private', 'never_send', '.docx', '.mp4', 'secret@example.com'))
data=json.loads(text.splitlines()[-1])
def evidence(q,start,stop):
    times=[t for t in data['times'] if start<=t<stop]
    return dict(question=q,start=start,end=stop,firstFrame=times[0],lastFrame=times[-1],
                complete=True,confidence=.995,quote=data['questions'][q-1]['stem'].split()[0])
parts=[evidence(i+1,a,b) for i,(a,b) in enumerate(zip(data['limits'],data['limits'][1:]))]
Path(args[args.index('--output-last-message')+1]).write_bytes(json.dumps({'clips':parts}).encode())
print('ignore diagnostic',file=sys.stderr)
"""


class Planner(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parent)
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        self.root = self.base / "private"
        self.root.mkdir()
        (self.root / "AGENTS.md").write_text("never_send", encoding="utf-8")
        (self.root / "never_send.docx").write_bytes(b"bad")
        lecture(self.root / "privateA.docx", A + " secret@example.com")
        lecture(self.root / "privateB.docx", B)
        self.bin = self.base / "codex.exe"
        self.bin.write_text(CLI, encoding="utf-8")
        self.group = dict(folder=str(self.root), documents=["privateA.docx", "privateB.docx"], videos=[])
        self.request = dict(folders=[self.group], codex=str(self.bin))

    @contextlib.contextmanager
    def mock_process(self, signed=True):
        real = subprocess.Popen
        runs = []

        def invoke(args, **kwargs):
            if args[0] == str(self.bin):
                runs.append(args[1])
                if not signed and args[1] == "login":
                    args = [sys.executable, "-c", "raise SystemExit(1)"]
                else:
                    args = [sys.executable, "-I", "-B", "-X", "utf8", *args]
            return real(args, **kwargs)

        with patch.object(local.tempfile, "gettempdir", return_value=str(self.base)), \
                patch.object(subprocess, "Popen", side_effect=invoke), \
                patch.dict(local.os.environ, OPENAI_API_KEY="never_send"):
            yield runs
        self.assertFalse(list(self.base.rglob("*.jpg")))
        self.assertFalse((self.root / ".gewu-lecture.json").exists())

    def auto_cli(self, *quotes):
        # Only the model fixture knows the transcript; it cannot copy any
        # candidate question wording, guessed number or file from the prompt.
        self.request["auto"] = True
        self.bin.write_text(CLI.split("def evidence")[0] + """
assert set(data) == {'limits', 'times'}
quotes = """ + repr(list(quotes)) + """
assert all(q not in text for q in quotes)
clips = []
for q, start, stop in zip(quotes, data['limits'], data['limits'][1:]):
    times = [t for t in data['times'] if start<=t<stop]
    clips.append(dict(start=start,end=stop,firstFrame=times[0],lastFrame=times[-1],
                      complete=True,confidence=.995,quote=q))
Path(args[args.index('--output-last-message')+1]).write_bytes(json.dumps({'clips':clips}).encode())
""", encoding="utf-8")

    def add_video(self, folder, file="1.mp4", split=False):
        root = self.base / folder
        root.mkdir()
        movie(root / file, split)
        self.request["folders"].append(dict(folder=str(root), documents=[], videos=[file], relativeParts=[folder]))
        return root

    def test_auto_hidden_names_multiroot_and_number_collisions(self):
        self.auto_cli(A, B)
        lecture(self.root / "privateA.docx", A)
        other = self.base / "second"
        other.mkdir()
        lecture(other / "privateA.docx", B)
        self.group["documents"] = ["privateA.docx"]
        self.request["folders"].append(dict(folder=str(other), documents=["privateA.docx"], videos=[]))
        # Same basename, different source positions. No title or number can
        # resolve which question is being explained.
        source = self.add_video("videos", "2025整理.mp4", True)
        with self.mock_process() as calls, patch.object(local.batch, "current_digest", side_effect=AssertionError):
            result = local.plan(self.request)
        self.assertEqual(calls, ["login", "exec"])
        self.assertEqual(result["unmatchedVideos"], [])
        self.assertTrue(any("不同版本" in w for w in result["review"]))
        self.assertEqual(len(result["plan"]["folders"]), 2)
        for group in result["plan"]["folders"]:
            book = group["lectures"][0]
            self.assertEqual(book["sources"][0]["videoFolder"], str(source))
            self.assertEqual(book["sources"][0]["clips"][0]["label"], "T1")
        with contextlib.redirect_stderr(None):
            built = local.batch.build([self.root, other], result["plan"], True, desktop=True)
        clips = [group["manifest"]["lectures"][0]["videos"][0] for group in built["folders"]]
        self.assertEqual(len({clip["file"] for clip in clips}), 2)
        for clip in clips:
            self.assertEqual(clip["sha256"], video.sha256(source / clip["file"]))
            self.assertEqual(clip["videoFolder"], str(source))

    def test_auto_multi_video_roots_and_independent_evidence(self):
        self.auto_cli(A, B)
        lecture(self.root / "privateA.docx", A)
        self.group["documents"] = ["privateA.docx"]
        source = self.add_video("clips", "1.mp4", True)
        self.add_video("more", "1.mp4")
        with self.mock_process() as calls, patch.object(local.batch, "current_digest", side_effect=AssertionError):
            result = local.plan(self.request)
        self.assertEqual(calls, ["login","exec","login","exec"])
        # Both videos point at the same lecture question. Neither is guessed.
        self.assertTrue(any("多个候选" in s for s in result["review"]))
        self.assertEqual(result["plan"]["folders"][0]["lectures"][0]["videos"], [])
        unused, = result["unmatchedVideos"]
        self.assertEqual(unused["videoFolder"], str(source))
        part, = unused["segments"]
        self.assertEqual((part["index"], part["quote"]), (2, B))
        ready = local.cut_matches(unused)
        finished = ready["clips"][0]
        self.assertEqual(finished["index"], 2)
        self.assertTrue(finished["file"].startswith("题库讲解-" + unused["sha256"][:16] + "（逐题）/"))
        self.assertEqual(finished["sha256"], video.sha256(source / finished["file"]))
        with patch.object(video, "encode", side_effect=AssertionError):
            self.assertEqual(ready, local.cut_matches(unused))
        with self.assertRaises(ValueError):
            local.cut_matches(dict(unused, sha256="0"*64))

    def test_auto_same_title_different_video_locations(self):
        with zipfile.ZipFile(self.root / "privateA.docx", "w") as archive:
            content = p(A, 20, 0) + p(B, 20, 0)
            archive.writestr("word/document.xml", f"<w:document {NS}><w:body>{content}</w:body></w:document>")
            archive.writestr("word/numbering.xml", f"<w:numbering {NS}>{BASE}</w:numbering>")
        self.group["documents"] = ["privateA.docx"]
        self.request.update(auto=True, codex=None)
        first = self.add_video("day-one", "privateA-T1.mp4")
        second = self.base / "day-two"
        second.mkdir()
        name = "privateA-T2.mp4"
        video.capture("-f", "lavfi", "-i", "color=white:size=320x180:rate=10:duration=3",
                      "-f", "lavfi", "-i", "sine=frequency=330:duration=3", "-c:v", "libx264",
                      "-c:a", "aac", "-n", second / name)
        self.request["folders"].append(dict(folder=str(second), documents=[], videos=[name]))
        with contextlib.redirect_stderr(None):
            result = local.plan(self.request)
            built = local.batch.build([self.root], result["plan"], True, desktop=True)["folders"][0]
        clips = built["manifest"]["lectures"][0]["videos"]
        self.assertEqual([(v["videoFolder"], v["number"]) for v in clips], [(str(first), 1), (str(second), 2)])
        for v in clips:
            self.assertEqual(v["sha256"], video.sha256(Path(v["videoFolder"]) / v["file"]))

    def test_auto_video_only_full_clip_no_recode(self):
        self.request["folders"].clear()
        self.auto_cli(B)
        source = self.add_video("independent", "随便起的名字.mp4")
        with self.mock_process(), patch.object(video, "split", side_effect=AssertionError):
            result = local.plan(self.request)
            self.assertEqual(result["plan"]["folders"], [])
            unused, = result["unmatchedVideos"]
            self.assertEqual(unused["segments"][0]["quote"], B)
            ready, = local.cut_matches(unused)["clips"]
            self.assertEqual(ready["file"], "随便起的名字.mp4")
            self.assertEqual(ready["sha256"], video.sha256(source / ready["file"]))

    def test_auto_ambiguous_evidence_or_formula_is_not_a_match(self):
        other = "体积为1.5升的气体怎样变化"
        self.assertIsNone(local.find_owner(other.replace("1.5","15"), [(1,{},local.evidence_text(other))]))
        with self.assertRaises(local.Review):
            local.find_owner(B, [(1,{},B),(2,{},B)])
        self.auto_cli("F = ma")
        self.add_video("bad")
        with self.mock_process():
            result = local.plan(self.request)
        self.assertTrue(result["review"])
        self.assertEqual(result["unmatchedVideos"], [])
        self.assertFalse(any(b["videos"] for b in result["plan"]["folders"][0]["lectures"]))

    def test_auto_offline_only_full_title_and_unique_number(self):
        self.request.update(auto=True, codex=None)
        self.group["documents"] = ["privateB.docx"]
        root = self.add_video("direct", "privateB-T1.mp4")
        self.add_video("unsigned", "1.mp4", True)
        with patch.object(local.batch, "current_digest", side_effect=AssertionError), contextlib.redirect_stderr(None):
            result = local.plan(self.request)
            built = local.batch.build([self.root], result["plan"], True, desktop=True)["folders"][0]
        self.assertTrue(any("未登录" in s for s in result["review"]))
        self.assertTrue(built["auto"])
        clip, = built["manifest"]["lectures"][0]["videos"]
        self.assertEqual((clip["videoFolder"], clip["file"]), (str(root), "privateB-T1.mp4"))
        self.assertFalse((self.root / local.batch.MANIFEST).exists())
        with self.assertRaises(ValueError):
            local.batch.build([self.root], result["plan"], False)

    def test_auto_exam_number_and_mixed_solution_only(self):
        self.auto_cli(B)
        file = self.root / "试卷.docx"
        lines = ["一、单选题", "12．" + B, "A.不变", "B.变大", "《测试卷》参考答案", "12．A", "【详解】电流保持不变。"]
        with zipfile.ZipFile(file, "w") as archive:
            content = "".join(p(line) for line in lines)
            archive.writestr("word/document.xml", f"<w:document {NS}><w:body>{content}</w:body></w:document>")
        self.group["documents"] = [file.name]
        self.add_video("exam", "讲解.mp4")
        with self.mock_process(), contextlib.redirect_stderr(None):
            result = local.plan(self.request)
            built = local.batch.build([self.root], result["plan"], True, desktop=True)["folders"][0]
        first = built["manifest"]["lectures"][0]
        self.assertEqual(first["sourceType"], "exam")
        self.assertEqual(first["videos"][0]["number"], 12)
        self.group["documents"].append("privateB.docx")
        with self.mock_process():
            result = local.plan(self.request)
        exam, lecture_book = result["plan"]["folders"][0]["lectures"]
        self.assertEqual(exam["videos"], [])
        self.assertEqual(len(lecture_book["videos"]), 1)

    def test_boundaries_and_two_lectures(self):
        self.group["videos"] = ["private.mp4"]
        movie(self.root / "private.mp4", True)
        with self.mock_process() as calls:
            result = local.plan(self.request)
        self.assertEqual(calls, ["login", "exec"])
        self.assertEqual(result["review"], [])
        first, second = result["plan"]["folders"][0]["lectures"]
        a, b = [q["sources"][0]["clips"][0]["ranges"][0] for q in (first, second)]
        self.assertEqual(a[0], 0)
        self.assertAlmostEqual(a[1], 4, delta=0.36)
        self.assertEqual(b, [a[1], 8])

    def test_proofreading_without_videos_uses_same_restricted_cli(self):
        self.request["proofread"] = True
        lecture(self.root / "privateA.docx", "求光华斜面上木块的的加速度 secret@example.com")
        self.bin.write_text(CLI.split("assert pages and")[0] + """
assert not pages
assert 'findings' in json.loads(Path('shape.json').read_bytes())['properties']
prompt=sys.stdin.buffer.read().decode('utf8')
assert all(token not in prompt for token in ('private', '.docx', 'secret', '@', 'never_send'))
rows=json.loads(prompt.splitlines()[-1])
hits=[dict(id=row['id'],kind='错别字',original='光华斜面',suggestion='光滑斜面') for row in rows if '光华斜面' in row['text']]
Path('result.json').write_bytes(json.dumps(dict(findings=hits)).encode())
""", encoding="utf-8")
        before = video.sha256(self.root / "privateA.docx")
        with self.mock_process() as calls:
            result = local.plan(self.request)
        self.assertEqual(calls, ["login", "exec"]*2)
        report = result["proofreading"]
        self.assertEqual((report["checked"], report["modelChecked"]), (2, 2))
        self.assertEqual([f["kind"] for f in report["findings"]], ["重复字词", "错别字"])
        self.assertNotIn("光滑斜面", json.dumps(result["plan"], ensure_ascii=False))
        self.assertEqual(video.sha256(self.root / "privateA.docx"), before)
        self.assertEqual(result["review"], [])
        self.assertFalse(list(self.base.rglob("result.json")))
        with self.mock_process(signed=False) as calls:
            offline = local.plan(self.request)["proofreading"]
        self.assertEqual(calls, ["login"])
        self.assertEqual(offline["modelChecked"], 0)
        self.assertEqual(len(offline["findings"]), 1)

    def test_proofreading_only_checks_selected_unchanged_files(self):
        lecture(self.root / "privateB.docx", "测量通过小灯泡的的电流大小")
        with self.mock_process() as calls:
            result = local.plan(self.request)
        self.assertEqual(calls, [])
        self.assertEqual(result["proofreading"]["findings"][0]["file"], "privateB.docx")
        lecture(self.root / "privateB.docx", "求水平面上物体质量")
        stale = local.proofread(result["plan"]["folders"], None, time.monotonic()+10)
        self.assertEqual(stale["checked"], 1)
        self.assertTrue(stale["truncated"])

    def test_word_only_skips_old_video_state_and_ffmpeg_even_on_apply(self):
        saved = self.root / local.batch.MANIFEST
        saved.write_bytes(b"untouched")
        with patch.object(local.batch, "current_digest", side_effect=AssertionError), \
                patch.object(video, "engine", side_effect=AssertionError), \
                patch.object(video, "split", side_effect=AssertionError), contextlib.redirect_stderr(None):
            result = local.plan(self.request)
            built = local.batch.build([self.root], result["plan"], True, desktop=True)["folders"][0]
        self.assertEqual((built["status"], built["videos"]), ("prepared", 0))
        self.assertEqual(len(built["manifest"]["lectures"]), 2)
        self.assertEqual(saved.read_bytes(), b"untouched")

    def test_separate_finished_clip_is_bound_directly_without_splitting(self):
        folder = self.base / "2026 视频"
        folder.mkdir()
        name = "privateA-T1.mp4"
        movie(folder / name)
        (self.root / name).write_bytes(b"wrong root")
        self.group.update(videoFolder=str(folder), videos=[name])
        with patch.object(local.batch, "current_digest", side_effect=AssertionError), \
                patch.object(video, "split", side_effect=AssertionError), self.mock_process() as calls, \
                contextlib.redirect_stderr(None):
            result = local.plan(self.request)
            group = result["plan"]["folders"][0]
            self.assertEqual(group["videoFolder"], str(folder))
            built = local.batch.build([self.root], result["plan"], True, desktop=True)["folders"][0]
        self.assertFalse(calls)
        self.assertFalse(result["review"])
        first = built["manifest"]["lectures"][0]
        self.assertEqual(first["lecture"], "privateA")
        self.assertEqual(first["videos"][0]["sha256"], video.sha256(folder / name))
        self.assertEqual((built["videos"], built["created"]), (1, 0))
        self.assertFalse((folder / local.batch.MANIFEST).exists())

    def test_local_only_without_cli_or_ffmpeg(self):
        self.request["codex"] = None
        self.group["documents"].append("never_send.docx")
        with patch.object(video, "engine", side_effect=AssertionError):
            result = local.plan(self.request)
            self.assertEqual(len(result["plan"]["folders"][0]["lectures"]), 2)
        self.group["videos"] = ["privateA-T1.mp4", "原片1.mp4"]
        for name in self.group["videos"]:
            movie(self.root / name)
        with self.mock_process() as calls:
            result = local.plan(self.request)
        self.assertFalse(calls)
        self.assertEqual(result["plan"]["folders"][0]["lectures"][0]["videos"][0]["file"], "privateA-T1.mp4")
        self.assertIn(local.NOT_READY, "".join(result["review"]))
        self.request["codex"] = str(self.bin)
        with self.mock_process(False) as calls:
            result = local.plan(self.request)
        self.assertEqual(calls, ["login"])
        self.assertIn(local.NOT_READY, "".join(result["review"]))

    def test_retry_pinned_clip_and_reject_moved_number(self):
        self.request["codex"] = None
        self.group["videos"] = ["privateA-1.mp4"]
        movie(self.root / "privateA-1.mp4")
        result = local.plan(self.request)
        first = result["plan"]
        first["folders"][0]["lectures"][0]["lecture"] = "2026年高二同步讲义·动量"
        local.batch.build([self.root], first, apply=True)
        with patch.object(video, "inspect", side_effect=AssertionError):
            self.assertEqual(local.plan(self.request)["plan"], first)
        lecture(self.root / "privateA.docx", B)
        again = local.plan(self.request)
        self.assertFalse(again["plan"]["folders"][0]["lectures"][0]["videos"])
        self.assertIn(local.NOT_READY, "".join(again["review"]))

    def test_no_unselected_documents_or_duplicate_videos(self):
        self.group["documents"] = ["privateB.docx"]
        self.group["videos"] = ["录制1.mp4", "录制2.mp4"]
        for name in self.group["videos"]:
            movie(self.root / name)
        with self.mock_process() as calls:
            result = local.plan(self.request)
        self.assertEqual(calls, ["login", "exec"] * 2)
        self.assertEqual(len(result["review"]), 2)
        self.assertIn("多个候选视频", result["review"][0])
        self.assertFalse(result["plan"]["folders"][0]["lectures"][0]["videos"])

    def test_disallow_fabricated_and_ambiguous_evidence(self):
        q = dict(stem=A, kind="exercise", number=1, group=1)
        item = dict(question=1, start=0, end=8, firstFrame=.25, lastFrame=7.75, complete=True,
                    confidence=.99, quote=A)
        def check(items, docs=None):
            local.validate(dict(clips=items), docs or [("a",q)], [0, 8], [.25, 4, 7.75])
        check([item])
        for change in (dict(file="x"), dict(question=2), dict(end=7), dict(firstFrame=4), dict(quote=B),
                       dict(lastFrame=7.6), dict(complete=False), dict(confidence=.8)):
            with self.subTest(change=change), self.assertRaises(local.Review):
                check([{**item, **change}])
        with self.assertRaises(local.Review):
            check([item], [("a",q), ("b",q)])
        with self.assertRaises(local.Review):
            check([item,item])

    def test_timeout_and_oversize_reply_clean_up(self):
        for body in ("import time;time.sleep(5)",
                     "from pathlib import Path;Path('result.json').write_bytes(b'x'*200000)"):
            self.bin.write_text(body, encoding="utf-8")
            with self.mock_process(), local.scratch() as folder:
                with self.assertRaises((local.Review, ValueError)):
                    local.execute(self.bin, folder, [], b"test", time.monotonic()+1)
        self.assertFalse(list(self.base.rglob("result.json")))


if __name__ == "__main__":
    unittest.main()
