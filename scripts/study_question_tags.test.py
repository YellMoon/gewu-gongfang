"""Small synthetic trees. No production connections or taxonomy changes."""
import json
import subprocess
import sys
import unittest

import study_question_tags as tags


def tree(extra=()):
    names = {
        '知识点': ['带电粒子在磁场中的运动', '动量定理', '动量定理的应用', '牛顿第二定律', '回旋加速器', '计算与分析', '实验过程'],
        '模型': ['传送带模型', '流体模型', *extra],
        '解题方法': ['图像法', '正交分解法', '光路的可逆性'],
    }
    return dict(taxonomy_systems=[dict(id=k, subject='物理', name=k) for k in names],
                taxonomy_nodes=[dict(id=k+str(i), system_id=k, parent_id=None, name=name)
                                for k, terms in names.items() for i, name in enumerate(terms)])


def choose(item, taxonomy=None):
    return tags.suggest_batch(taxonomy or tree(), [item])[0]


def names(rows):
    return {r['name'] for r in rows if r['eligible']}


class QuestionTags(unittest.TestCase):
    def test_one_question_multiple_concepts_and_systems(self):
        item = dict(stem='一带电粒子垂直射入匀强磁场，在运动中受到阻力 f = k v。',
                    sub_questions=[dict(stem='求速度方向。'), dict(stem='求粒子通过的路程和位移。')],
                    analysis='由动量定理得，阻力的冲量与动量变化量有关。')
        proposed = choose(item)
        self.assertEqual(names(proposed), {'带电粒子在磁场中的运动', '动量定理的应用', '动量定理'})
        targets = {tags.LINEAR, '求速度方向', '求路程', '求位移'}
        self.assertEqual({r['name'] for r in proposed if r.get('missing')}, targets)
        self.assertTrue(all(r['node_id'] is None and not r['eligible'] for r in proposed if r.get('missing')))
        linked = choose(item, tree(sorted(targets)))
        self.assertEqual(names(linked), names(proposed) | targets)
        self.assertTrue(all(r['node_id'] and len(r['evidence']) == 2 for r in linked))

    def test_linear_resistance_variants_not_square(self):
        for expr in ['f=k v', 'f＝kv', r'\mathrm{f} = k \cdot v', '阻力与速度大小成正比']:
            self.assertIn(tags.LINEAR, names(choose(dict(stem='小球受到阻力，'+expr+'。'), tree([tags.LINEAR]))), expr)
        for expr in ['f=kv^2', 'f=kv²', 'f=kv的平方', 'f=k v v', 'f=k/v', '阻力与速度的平方成正比']:
            self.assertNotIn(tags.LINEAR, names(choose(dict(stem='小球受到阻力，'+expr+'。'), tree([tags.LINEAR]))), expr)

    def test_different_questions_never_inherit_tags_from_their_group_or_options(self):
        base = dict(headings=['传送带模型', '图像法'], topic='物理', answer='图像法', options=['传送带上的滑块'])
        a, b = tags.suggest_batch(tree(), [dict(base, stem='传送带上放置一滑块，求速度。'),
                                           dict(base, stem='小球被水平抛出，求速度。')])
        self.assertEqual(names(a), {'传送带模型'})
        self.assertEqual(b, [])

    def test_method_requires_actual_reasoning_and_positive_evidence(self):
        item = dict(stem='如图像所示，小车沿直线运动。', headings=['图像法'])
        self.assertFalse(names(choose(item)))
        self.assertFalse(names(choose(dict(item, analysis='不能用图像法，因为斜率不清楚。'))))
        self.assertIn('图像法', names(choose(dict(item, analysis='图像与时间轴围成的面积表示小车位移。'))))
        self.assertNotIn('动量定理的应用', names(choose(dict(stem='粒子受到阻力。', analysis='不能用动量定理得出结果。'))))

    def test_dynamic_nodes_need_two_sources_stay_advisory(self):
        item = dict(stem='某回旋加速器实验过程涉及计算与分析。', headings=['回旋加速器', '计算与分析', '实验过程'])
        rows = choose(item)
        self.assertEqual([r['name'] for r in rows], ['回旋加速器'])
        self.assertFalse(rows[0]['eligible'])
        self.assertEqual(choose(dict(item, headings=[])), [])

    def test_same_name_multi_match_and_other_subject(self):
        catalog = tree(['传送带模型'])
        rows = choose(dict(stem='传送带上放置一物块。'), catalog)
        self.assertEqual(len(rows), 2)
        self.assertFalse(names(rows))
        self.assertEqual(choose(dict(stem='传送带上放置一物块。', subject='历史')), [])

    def test_targets_must_be_questions_not_givens(self):
        targets = ['求时间', '求速率', '求加速度', '求平均速度', '求动能', '求冲量']
        item = dict(stem='小车的速率为5，已知加速度和运动时间，初动能已知。',
                    sub_questions=[{'stem': '求运动时间、速率、加速度和平均速度。'}, {'stem': '求动能和冲量。'}])
        self.assertEqual(names(choose(item, tree(targets))), set(targets))
        self.assertFalse(names(choose(dict(item, sub_questions=[]), tree(targets))))
        self.assertEqual(names(choose(dict(stem='求小车在时间t内的平均速度。'), tree(targets))), {'求平均速度'})

    def test_word_math_subpart_content_and_no_cross_part_false_positives(self):
        catalog = tree([tags.LINEAR, '求速率', '求加速度', '求动能', '求路程'])
        rows = choose(dict(stem='运动中阻力<span data-latex="f=k v"></span>。求：',
                           sub_questions=[{'content': '粒子转过的最大路程。'},
                                          {'content': '求竖直运动的加速度大小。'},
                                          {'content': '若要求动能进行回收，求电阻。'}]), catalog)
        self.assertEqual(names(rows), {tags.LINEAR, '求路程', '求加速度'})
        unrelated = choose(dict(stem='氢原子中的电子绕核运动。',
                                sub_questions=[{'stem': '将矩形环电流放在匀强磁场中。'}]))
        self.assertNotIn(tags.MAGNET, names(unrelated))

    def test_cli(self):
        items = [dict(stem='传送带上放置一物块。'), dict(stem='理论知识。')]
        data = json.dumps(dict(taxonomy=tree(), items=items), ensure_ascii=False).encode('utf8')
        output = subprocess.run([sys.executable, '-I', '-B', '-X', 'utf8', tags.__file__],
                                input=data, capture_output=True, check=True, timeout=10)
        self.assertEqual(json.loads(output.stdout)['proposals'], tags.suggest_batch(tree(), items))


if __name__ == '__main__':
    unittest.main()
