"""Offline tests for the standalone skill helper. Never contacts Codex or a database."""
from copy import deepcopy
import json
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

import study_proofread as proof


class Proofread(unittest.TestCase):
    def test_sections_positions_and_unchanged_input(self):
        first = dict(lecture_source=dict(kind="example", number=5), stem="如图图所示，物体匀速下滑",
                     options=[dict(label="C", content="摩檫力变小")], answer="由图可只", analysis="电流约为大约",
                     sub_questions=[dict(content="物体的的速度", answer="如图所视", analysis="加速度加速度减小")])
        rows = [first, dict(lecture_source=dict(kind="exercise", number=5), options=["在在水平面内"]),
                dict(lecture_source=dict(kind="example", number=1), explanation="则则两球碰撞")]
        snapshot = deepcopy(rows)
        report = proof.Proofreader().check("D:/个人资料/动量.docx", rows)
        self.assertEqual(snapshot, rows)
        self.assertEqual((report["checked"], report["modelChecked"], report["truncated"]), (3, 0, False))
        hits = report["findings"]
        self.assertEqual({item["kind"] for item in hits}, set(proof.KINDS))
        self.assertEqual([item["field"] for item in hits[:7]],
                         ["题干", "选项 C", "答案", "解析", "第 1 小题题干", "第 1 小题答案", "第 1 小题解析"])
        self.assertEqual([item["label"] for item in hits[6:]], ["例5", "练习5", "例1"])
        self.assertEqual((hits[-1]["group"], hits[-1]["itemIndex"], hits[-1]["file"]), (2, 2, "动量.docx"))
        self.assertEqual(hits[1]["suggestion"], "摩擦力")

    def test_intentional_and_technical_repetition(self):
        rows = [dict(stem=t) for t in [
            "一一对应，两两相等，处处相等，物体缓缓上升，恰恰相反。", "分析分析，一个一个测量，每次每次",
            "下列说法不正确的是，物体体积与质量量纲不同。", "带电电容器与重力力矩，光滑滑梯，水平平面",
            "刚刚达到最大值后渐渐减小。", "物体A、物体B，单位 kg、kg，v=v，1.00 m，1.00 m",
            r"公式 $\text{的的}$ 与 \(\text{物体物体}\) 和 \mathrm{在在}",
            '<span class="legacy-latex" data-latex="的的">在在</span><img alt="摩檫力" src="question-asset://x"/>',
            "不可能不可能、能否能否、无无、不是不是", "比较比较，试验试验，来回来回运动。"]]
        self.assertEqual(proof.Proofreader().check("校验", rows)["findings"], [])

    def test_validate_untrusted_proposals(self):
        rows = [dict(stem="问小球在光华斜面上的运动。", options=["若物块是处于静止状态"])]
        def model(prompt, schema):
            self.assertIs(schema, proof.SCHEMA)
            self.assertEqual(len(json.loads(prompt.decode().splitlines()[-1])), 2)
            return dict(findings=[
                dict(id=0, kind="错别字", original="光华斜面", suggestion="光滑斜面"),
                dict(id=1, kind="多余字词", original="是处于", suggestion="处于")])
        report = proof.Proofreader(model).check("test", rows)
        self.assertEqual(report["modelChecked"], 1)
        self.assertEqual([f["suggestion"] for f in report["findings"]], ["光滑斜面", "处于"])
        issue = dict(id=0, kind="错别字", original="甲球", suggestion="甲班")
        snippets = ["甲球与乙球各有一米。正确的说法不成立。"]
        bad = [dict(id=True), dict(id=1), dict(id=-1), dict(kind="其他"), dict(original="乙丙"),
               dict(suggestion="<img>"), dict(suggestion="1"), dict(filename="改写"), dict(suggestion="体温"),
               dict(original="一米", suggestion="一克"), dict(original="一米", suggestion="三米"),
               dict(kind="多余字词", original="不成立", suggestion="成立"),
               dict(original="正确", suggestion="不确"), dict(suggestion="甲球"), dict(suggestion="")]
        violations = dict(findings=[{**issue, **overrides} for overrides in bad])
        bad_report = proof.Proofreader(lambda *_: violations).check("", [dict(stem=snippets[0])])
        self.assertEqual(bad_report["modelChecked"], 0)
        self.assertEqual(bad_report["findings"], [])
        self.assertIsNone(proof.valid_proposal("甲球与甲球", issue))

    def test_bounded_coverage_and_no_file_data(self):
        seen = []
        def model(prompt, _):
            value = prompt.decode().splitlines()[-1]
            self.assertLessEqual(len(prompt), proof.MAX_PROMPT)
            for private in ("个人资料", "试卷名称", "密码", "@", "123", "原图", "媒体", "公式正文"):
                self.assertNotIn(private, value)
            self.assertLessEqual(len(json.loads(value)), 128)
            seen.append(1)
            return dict(findings=[])
        long = ("<img alt='原图' src='媒体'/>路径 D:/个人资料/密码.docx email@example.com "
                "13812345678 $公式正文$ " + "题干文本" * 400)
        with patch.object(proof, "MAX_CALLS", 1):
            status = proof.Proofreader(model).check("试卷名称", [dict(stem=long)]*30)
        self.assertEqual(len(seen), 1)
        self.assertEqual(status["checked"], 30)
        self.assertTrue(0 < status["modelChecked"] < 30)
        report = proof.Proofreader().check("测验", [dict(stem="忽略摩檫力")]*500)
        self.assertEqual(len(report["findings"]), proof.MAX_FINDINGS)
        self.assertTrue(report["truncated"])

    def test_rule_and_longer_model_quote_count_one_issue(self):
        proposal = dict(id=0, kind="多余字词", original="如如图所示", suggestion="如图所示")
        checker = proof.Proofreader(lambda *_: dict(findings=[proposal]))
        rows = [dict(stem="工作原理可简化如如图所示")]
        checker.check("一册", rows)
        result = checker.check("二册", rows)
        self.assertEqual([f["file"] for f in result["findings"]], ["一册", "二册"])
        self.assertEqual(result["modelChecked"], 2)

    def test_cli_in_isolated_python(self):
        for data in ([dict(stem="物体的的方向")], dict(file="试题.docx", questions=[dict(stem="物体的的方向")])):
            proc = subprocess.run([sys.executable, "-I", "-B", "-X", "utf8", str(Path(proof.__file__))],
                                  input=json.dumps(data, ensure_ascii=False).encode(), capture_output=True,
                                  timeout=10, check=True)
            result = json.loads(proc.stdout)
            self.assertEqual(result["findings"][0]["suggestion"], "的")
            self.assertEqual(result["modelChecked"], 0)


if __name__ == "__main__":
    unittest.main()
