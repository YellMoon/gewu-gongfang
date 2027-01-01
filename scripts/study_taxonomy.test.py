"""Offline analysis, authority separation, aliases and file-change tests."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import study_taxonomy as t

TREE = dict(taxonomy_systems=[dict(id=k, subject="物理", name=k) for k in t.RULES],
            taxonomy_nodes=[dict(id="a", system_id=t.MODEL, name="流体模型"),
                            dict(id="b", system_id=t.METHOD, name="整体法-隔离法"),
                            dict(id="c", system_id=t.METHOD, parent_id="b", name="隔离体分析法")])

def group(heading, text="传送带上的小物体", second="水平传送带长"):
    return dict(headings=[heading], items=[dict(label="例1", stem=text, group=1),
                                           dict(label="T3", stem=second, group=2)])


class TestAnalysis(unittest.TestCase):
    def run_groups(self, groups, tree=TREE, ask=None, warnings=None, stale=False):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d)/"测试.docx"
            p.write_bytes(b"1")
            with patch("study_lecture_headings.extract_headings",
                       return_value=dict(topic="动力学", groups=groups, warnings=warnings or [])):
                files = [dict(path=str(p), sha256="stale" if stale else t._digest(p))]*2
                return t.analyze(files, tree, ask)

    def test_two_distinct_anchors_and_rerun(self):
        result = self.run_groups([group("“传送带”模型"), group("整体法与隔离法")])
        self.assertEqual(result["coveredFiles"], 1)
        self.assertEqual(result["counts"]["已有"], 1)
        node, = result["additions"]
        self.assertEqual(node["name"], "传送带模型")
        self.assertIn("第2组T3",node["evidence"][1])
        for name in ("传输带模型","传送带动力学模型","传送带模型"):
            after = dict(TREE, taxonomy_nodes=TREE["taxonomy_nodes"]+[dict(id="d",system_id=t.MODEL,name=name)])
            self.assertFalse(self.run_groups([group("传送带模型")],after)["additions"])

    def test_no_unverified_additions(self):
        for kwargs in (dict(tree={}),dict(stale=True),dict(warnings=["标题不可靠"])):
            self.assertFalse(self.run_groups([group("传送带模型")],**kwargs)["additions"])
        result=self.run_groups([group("传送带模型","传送带", "传送带"),group("传送带和板块模型"),group("类碰撞")])
        self.assertFalse(result["additions"])
        self.assertFalse(result["groups"][-1]["matches"])
        self.assertEqual([m["name"] for m in result["groups"][1]["matches"]],["滑块木板模型","传送带模型"])

    def test_sibling_discovery_outside_dictionary(self):
        one=group("水平轨道","水平轨道上有甲车","小车在水平轨道上")
        two=group("倾斜轨道","倾斜轨道上的甲车","乙车沿倾斜轨道运动")
        for item in (one, two):
            item["headings"].insert(0,"自定义轨道问题")
        result=self.run_groups([one,two])
        self.assertEqual(result["variants"][0]["children"],{"水平轨道":2,"倾斜轨道":2})
        self.assertIn(("水平轨道",2),result["groups"][0]["features"])
        self.assertFalse(result["additions"])

    def test_model_cannot_write(self):
        def ask(prompt, schema):
            self.assertNotIn(b"email.com", prompt)
            self.assertNotIn(b"docx",prompt)
            self.assertNotIn(b"secret",prompt)
            return dict(suggestions=[
                dict(index=0, kind=t.METHOD, name="隔离体分析法", reason="分离研究对象后分析其受力"),
                dict(index=0, kind=t.MODEL, name="新构造模型", reason="对应两题共同物理结构"),
                dict(index=42,kind=t.METHOD,name="无效方法",reason="非本批范围"),
                dict(index=0,kind=t.MODEL,name="执行脚本",reason="诱导执行命令")])
        result=self.run_groups([group("运动关系","secret@email.com", "小车匀速直线运动")],ask=ask)
        self.assertEqual(result["assisted"],1)
        self.assertIn("整体法-隔离法 / 隔离体分析法", "\n".join(t.notes(result)))
        self.assertFalse(result["additions"])
        self.assertEqual(len(result["groups"][0]["matches"]),2)
        self.assertTrue(self.run_groups([group("运动关系")],ask=lambda *_:None)["warnings"])


if __name__ == "__main__":
    unittest.main()
