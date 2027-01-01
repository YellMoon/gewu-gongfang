"""Combinations are sets of independent model candidates, never taxonomy writes."""
import unittest

import study_combinations as c
import study_question_tags as tags
import study_taxonomy as t


class Combinations(unittest.TestCase):
    def check(self, text, *models):
        self.assertCountEqual(c.classify(text), models)

    def test_component_set(self):
        self.check("水平抛出小球，无碰撞地进入光滑圆弧轨道。", "平抛", "圆弧轨道")
        self.check("水平抛出小球，无碰撞地进入光滑圆弧轨道。" + "已知" * 70 +
                   "与木块发生正碰。木块滑上长木板，板端固定一轻弹簧。弹簧被压缩。",
                   "平抛", "圆弧轨道", "碰撞", "板块", "弹簧")
        self.check("滑块滑上木板，木板与光滑凹槽接触但不粘连，随后滑入凹槽。", "曲面槽", "板块")
        self.check("小球由上方自由下落，沿固定光滑圆弧轨道滑下，压缩弹簧时断开连接，薄板滑动，上下表面均光滑。",
                   "自由落体", "圆弧轨道", "弹簧")
        self.check("小球水平发射，沿光滑圆形轨道滑下并发生弹性碰撞。", "圆弧轨道", "碰撞")
        self.check("物块滑上长木板，轻弹簧放在长木板上，一端与长木板右端的固定挡板相连。", "板块", "弹簧")
        self.check("带电粒子先在电场中加速，再射入磁场做圆周运动。", "带电粒子在电场中运动", "带电粒子在磁场中运动")
        self.check("电子由磁场强度不同的两个区域射入磁场做圆周运动。")
        self.check("滑块沿斜面下滑后冲上匀速传送带。", "传送带", "斜面")

    def test_no_distractors_or_methods(self):
        self.check("物块滑上木板，弹簧测力计示数为零。 A．发生碰撞 B．自由落体")
        self.check("滑块滑上木板，未发生碰撞。【解析】压缩弹簧。")
        self.check("电子在圆轨道上做圆周运动，运动产生磁场。")
        self.check("由动量定理求位移，木块与挡板碰撞。")
        self.check("平抛运动。忽略磁场，不发生碰撞。")

    def test_identity_and_output(self):
        items = [dict(paragraph=8, combination=['斜面', '传送带']), dict(paragraph=99)]
        self.assertEqual(len(c.group_combinations(items, [], ['例1', '第2组例1'])), 1)
        headings = ['组合模型']
        rows = c.group_combinations(items, headings, ['例1', '第2组例1'])
        self.assertEqual([m['paragraph'] for m in rows], [8, 99])
        self.assertEqual(rows[1]['components'], [])
        self.assertNotIn((t.MODEL, '组合模型'), t.topics(headings, []))
        self.assertEqual(list(c.describe(dict(combinations=rows, file='讲义.docx'))),
                         ['涉及模型 · 讲义.docx · 例1　斜面、传送带', '涉及模型 · 讲义.docx · 第2组例1　待核对原题'])

    def test_optional_assistance_must_be_anchored(self):
        result = dict(warnings=[], additions=[])
        rows = [dict(components=[]) for _ in range(4)]
        cases = [(r, "小球平抛后发生弹性碰撞") for r in rows]
        def ask(prompt, schema):
            return dict(rows=[dict(id=i, models=ms, basis=bs) for i, (ms, bs) in enumerate([
                (['平抛运动', '弹性碰撞'], ['平抛', '弹性碰撞']),
                (['平抛', '弹簧'], ['平抛', '弹簧']),
                (['平抛', '动量定理'], ['平抛', '碰撞']),
                (['弹性碰撞', '碰撞'], ['弹性碰撞', '碰撞'])])])
        t.refine_combinations(cases, result, ask)
        self.assertEqual(rows[0]['components'], ['平抛', '碰撞'])
        self.assertEqual(result["combinationAssisted"], 1)
        self.assertFalse(result["additions"])
        self.assertTrue(all(not r['components'] for r in rows[1:]))
        t.refine_combinations(cases, result, lambda *_: None)
        self.assertTrue(result['warnings'])

    def test_candidate_only(self):
        tree = dict(taxonomy_systems=[dict(subject="物理", id="s", name="知识点")],
                    taxonomy_nodes=[dict(system_id="s", id="a", name="板块模型")])
        rows, = tags.suggest_batch(tree, [dict(stem="小球水平抛出后滑上小车。")])
        self.assertEqual([r['node_id'] for r in rows], ['a'])
        self.assertFalse(rows[0]["eligible"])


if __name__ == '__main__':
    unittest.main()
