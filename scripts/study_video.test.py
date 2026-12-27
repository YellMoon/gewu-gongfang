"""Run python -B -X utf8 scripts/study_video.test.py with FFmpeg available."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import study_video as sv


class StudyCuts(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parent)
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.source = self.root / "电磁感应 T41-T45.mp4"
        self.source.write_bytes(b"test")
        self.plan = {"sourceSha256": sv.sha256(self.source),
                     "clips": [{"label": "例1", "ranges": [[0, 1], [1.5, 2]]},
                               {"label": "1", "ranges": [[2.1, 4]], "freezeAt": 3}]}
        self.info = dict(fps=20, duration=4, audio=1)
        self.out = self.root / "逐题"

    def split(self, apply=True):
        return sv.split(self.source, self.info, self.plan, self.out, apply)

    def test_dry_run_and_source_change(self):
        clips = self.split(False)["clips"]
        self.assertEqual([v["file"] for v in clips], ["电磁感应-例1.mp4", "电磁感应-T1.mp4"])
        self.assertEqual(clips[0]["duration"], 1.5)
        self.assertFalse(self.out.exists())
        self.source.write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "不一致"):
            self.split()
        self.assertFalse(self.out.exists())

    def test_refuse_ambiguous_or_out_of_bounds_intervals(self):
        for invalid in ({"label":"例1"}, {"label":"../41"}, {"label":"T0"}, {"freezeAt":1},
                        {"freezeAt":4}, {"ranges":[[1, 4]]}, {"ranges":[[2, 5]]},
                        {"ranges":[[2, 2]]}, {"ranges":[[2, float("nan")]]},
                        {"ranges":[[2, 3], [2.5, 4]]}, {"unexpected":True}):
            with self.subTest(invalid=invalid):
                old = self.plan["clips"][1]
                self.plan["clips"][1] = dict(old, **invalid)
                with self.assertRaises(ValueError):
                    self.split()
                self.plan["clips"][1] = old
                self.assertFalse(self.out.exists())

    def test_existing_target_is_protected_before_any_encoding(self):
        self.out.mkdir()
        old = self.out / "电磁感应-T1.mp4"
        old.write_bytes(b"mine")
        with self.assertRaisesRegex(ValueError, "保留原文件"):
            self.split()
        self.assertEqual(old.read_bytes(), b"mine")
        self.assertEqual([old], list(self.out.iterdir()))

    def test_low_space_and_failure_leave_no_mp4(self):
        with patch.object(sv.shutil, "disk_usage") as usage:
            usage.return_value.free = 1
            usage.return_value.total = 100
            with self.assertRaisesRegex(ValueError, "空间不足"):
                self.split()

        def interrupt(source, stage, info, clip):
            stage.write_bytes(b"partial")
            raise KeyboardInterrupt()

        with patch.object(sv, "encode", interrupt), self.assertRaises(KeyboardInterrupt):
            self.split()
        self.assertFalse(list(self.out.rglob("*.mp4")))
        with sv.workspace(self.out):
            with self.assertRaisesRegex(ValueError, "已有剪辑任务"):
                self.split()

    def test_disallow_unowned_staging_directory(self):
        stage = self.out / ".gewu-video"
        stage.mkdir(parents=True)
        original = stage / "encoding.mp4"
        original.write_bytes(b"unknown")
        with self.assertRaisesRegex(ValueError, "归属"):
            self.split()
        self.assertEqual(original.read_bytes(), b"unknown")

    def test_real_ffmpeg_decode_resume_freeze_and_preview(self):
        sv.capture("-f", "lavfi", "-i", "testsrc2=size=320x180:rate=20:duration=4",
                   "-f", "lavfi", "-i", "sine=frequency=300:duration=4",
                   "-af", "volume=enable='between(t,1,1.8)':volume=0",
                   "-c:v", "libx264", "-c:a", "aac", "-y", self.source)
        original = sv.sha256(self.source)
        result = sv.main(["inspect", str(self.source)])
        self.assertEqual(result["sourceSha256"], original)
        self.assertTrue(result["longestSilences"])
        for action, suffix in (("listen", ".mp3"), ("sheet", ".jpg")):
            target = self.root / ("预览" + suffix)
            cmd = [action, str(self.source), str(target), "--start", "1", "--end", "3"]
            if action == "sheet":
                cmd += ["--count", "3"]
            self.assertGreater(sv.main(cmd)["bytes"], 100)
            with self.assertRaises(FileExistsError):
                sv.main(cmd)
        focused = ["sheet", str(self.source), str(self.root / "单帧.jpg"), "--times"]
        with self.assertRaisesRegex(ValueError, "采样点"):
            sv.main(focused + ["4.01"])
        self.assertGreater(sv.main(focused + ["1.7"])["bytes"], 100)
        self.plan["sourceSha256"] = original
        path = self.root / "计划.json"
        path.write_text(json.dumps(self.plan, ensure_ascii=False), encoding="utf-8")
        command = ["split", str(self.source), str(path), "--out", str(self.out), "--apply"]
        clips = sv.main(command)["clips"]
        self.assertEqual(["created", "created"], [v["status"] for v in clips])
        final = self.out / clips[1]["file"]
        self.assertEqual(clips[1]["sha256"], sv.sha256(final))
        # A static tail must keep the audio running to the intended end.
        frames = sv.capture("-ss", "1.2", "-i", final, "-vf", "scale=16:9,format=gray",
                            "-an", "-f", "rawvideo", "pipe:1")
        self.assertGreater(len(frames), 144*8)
        self.assertLess(sum(abs(x-y) for x, y in zip(frames[:144], frames[-144:])), 144)
        audio = sv.capture("-ss", "1.5", "-i", final, "-vn", "-f", "s16le", "pipe:1")
        self.assertGreater(len(audio), 30000)
        self.assertTrue(any(audio))
        before = sum(f.stat().st_size for f in self.out.rglob("*") if f.is_file())
        stage = self.out / ".gewu-video/encoding.mp4"
        stage.write_bytes(b"previous interrupted run")
        with patch.object(sv, "encode", side_effect=AssertionError):
            again = sv.main(command)["clips"]
        self.assertEqual(["reused", "reused"], [v["status"] for v in again])
        self.assertEqual(before, sum(f.stat().st_size for f in self.out.rglob("*") if f.is_file()))
        self.assertEqual(sv.sha256(self.source), original)
        self.plan["clips"][1]["freezeAt"] = 3.2
        with self.assertRaisesRegex(ValueError, "保留原文件"):
            self.split()
        final.write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "保留原文件"):
            sv.main(command)


if __name__ == "__main__":
    unittest.main()
