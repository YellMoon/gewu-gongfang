"""Conservative question-level proposals against an existing physics taxonomy.
No network or writes. A heading alone never assigns its category to a question.
"""
from collections import Counter, defaultdict
import json
from html import unescape
from pathlib import Path
import re
import sys
import unicodedata
# The portable skill invokes this file with Python's isolated (-I) mode.
if __name__ == '__main__' and sys.flags.isolated:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
import study_combinations as combos


KNOW, MODEL, METHOD = '知识点', '模型', '解题方法'
KINDS = (KNOW, MODEL, METHOD)
LIMIT = 16 * 1024**2

# Each pair of patterns describes two independent, question-specific facts.
# Law names alone (for example in a choice or a list of possible methods)
# are not a demonstration that the law was used.
LAWS = {
    '动量守恒定律': (r'动量守恒', r'碰撞|相撞|反冲|爆炸|共速|共同速度|合外力.{0,5}(?:为零|为0)|光滑水平|水平光滑'),
    '动量定理': (r'动量定理', r'冲量|动量变化|动量变化量|碰撞|撞击|作用时间|冲击力|平均力|平均阻力'),
    '动能定理': (r'动能定理', r'做功|作功|克服.{0,6}力|动能变化|合外力|摩擦力|阻力'),
    '机械能守恒定律': (r'机械能守恒', r'光滑|不计.{0,4}(?:阻力|摩擦)|无摩擦|重力势能|弹性势能|只有重力'),
    '能量守恒定律': (r'能量守恒', r'内能|释放|产生的热量|损失的机械能|转化为|消耗的电能'),
    '牛顿第二定律': (r'牛顿第二定律|牛顿第2定律', r'加速度|合外力|合力|F=ma|=ma|提供向心力'),
    '牛顿第三定律': (r'牛顿第三定律|牛顿第3定律', r'反作用力|相互作用|大小相等.{0,7}方向相反'),
    '胡克定律': (r'胡克定律', r'劲度系数|形变量|伸长量|压缩量|弹簧弹力'),
    '万有引力定律': (r'万有引力定律|万有引力提供向心力', r'行星|恒星|地球|卫星|天体|月球|飞船|轨道半径'),
    '库仑定律': (r'库仑定律', r'电荷量|点电荷|静电力|静电力常量'),
    '法拉第电磁感应定律': (r'法拉第电磁感应定律', r'磁通量|感应电动势|切割磁感线|感应电流'),
    '楞次定律': (r'楞次定律', r'磁通量|感应电流|感应磁场|磁场方向'),
    '焦耳定律': (r'焦耳定律', r'电热|热量|焦耳热|发热功率'),
    '闭合电路欧姆定律': (r'闭合电路(?:的)?欧姆定律', r'内阻|路端电压|电动势|外电路'),
    '热力学第一定律': (r'热力学第一定律', r'内能|吸热|放热|吸收.{0,5}热量|气体.{0,8}做功'),
    '光的折射定律': (r'折射定律', r'折射率|入射角|折射角'),
}

# The first expression must be in the actual stem. A second cue can be in
# the same stem or in the worked solution. Both must match to enable a rule.
SETUPS = {
    KNOW: {
        '平抛运动': (r'平抛运动|水平抛出|沿水平方向抛出', r'落地|着地|水平位移|竖直位移|飞行时间|下落高度'),
        '竖直上抛运动': (r'竖直(?:向)?上抛', r'最高点|上升高度|返回抛出点|上升时间'),
        '自由落体运动': (r'自由落体运动|自由下落', r'由静止|从静止|忽略空气阻力|不计空气阻力|下落时间'),
        '简谐运动': (r'简谐运动|简谐振动', r'平衡位置|振幅|回复力|振动周期'),
        '弹性碰撞': (r'(?<!非)弹性(?:正)?碰撞|(?<!非)弹性正碰', r'碰前|碰后|碰撞后|碰撞前|碰撞过程中|动能守恒'),
        '非弹性碰撞': (r'非弹性碰撞', r'碰后|碰撞后|共同速度|粘在一起|损失的动能'),
        '双星多星问题': (r'双星系统|双星模型|两颗恒星', r'共同质心|共同的.{0,4}点|绕.{0,8}转动|绕.{0,8}圆周运动'),
        '洛伦兹力': (r'洛伦兹力', r'带电粒子|电子|带电小球|质子|带电微粒'),
        '光电效应': (r'光电效应', r'光电子|逸出功|遏止电压|截止频率|极限频率'),
        '全反射': (r'全反射', r'临界角|入射角|折射率'),
        '滑动摩擦力': (r'滑动摩擦力', r'动摩擦因数|动摩擦系数|正压力|相对滑动'),
        '向心力': (r'向心力', r'圆周运动|角速度|轨道半径|转动半径'),
        '电磁感应': (r'电磁感应现象|电磁感应实验', r'磁通量|感应电流|感应电动势'),
    },
    MODEL: {
        '传送带模型': (r'传送带|输送带', r'滑块|物块|货物|小包裹|工件|煤块|物体.{0,12}放'),
        '滑块木板模型': (r'长木板|木板|长板', r'滑块|物块|小木块|小块'),
        '双星模型': (r'双星系统|双星模型|两颗恒星', r'绕.{0,12}(?:转动|圆周运动)|共同质心'),
        '人船模型': (r'小船|船上|船头|船尾', r'人.{0,8}(?:行走|走向|移动)|船头.{0,8}走到船尾|船尾.{0,8}走到船头'),
        '斜面模型': (r'斜面', r'滑块|物块|木块|下滑|上滑'),
        '汽缸活塞模型': (r'[汽气]缸', r'活塞'),
        '线框模型': (r'线框|矩形线圈', r'磁场|磁通量|磁感应强度'),
        '弹簧模型': (r'弹簧(?!测力计)', r'劲度系数|弹性势能|压缩量|伸长量'),
        '圆弧轨道模型': (r'圆弧.{0,4}轨道', r'半径|最高点|最低点'),
        '流体模型': (r'水流|气流|流体|水柱|喷射|风力发电', r'密度|流量|每秒.{0,6}质量|横截面积'),
        '流体冲击力': (r'水流|气流|流体|水柱|风速|喷出.{0,4}水', r'冲击力|冲力|冲击.{0,10}(?:力|压强)|喷射.{0,8}反作用力'),
        '空气阻力': (r'空气阻力', r'阻力.{0,8}速度.{0,6}(?:成正比|平方)|终端速度|收尾速度'),
        '摩擦力冲量': (r'摩擦力', r'摩擦力.{0,8}冲量'),
        '带电粒子在组合场中偏转': (r'带电粒子|质子|电子束', r'先.{0,12}电场.{0,18}再.{0,10}磁场|电场.{0,10}偏转.{0,12}进入.{0,8}磁场'),
        '带电粒子在梯度磁场中偏转': (r'带电粒子|质子|电子束', r'梯度磁场|磁感应强度随.{0,6}线性'),
    },
    METHOD: {
        '整体法隔离法': (r'整体法|作为(?:一个)?整体|以.{1,8}为整体', r'隔离法|隔离.{1,8}(?:分析|研究)|再对.{1,5}(?:分析|受力|由)'),
        '正交分解法': (r'正交分解', r'沿.{1,6}方向|水平分量|竖直分量|建立.{0,5}坐标系'),
        '图像法': (r'图像法|图象法|图像|图象', r'斜率|围成的面积|横轴所围|纵截距|图线下.{0,4}面积'),
        '利用图象的斜率': (r'图像|图象|图线', r'斜率.{0,8}(?:表示|为|等于|可得|可知)'),
        '利用图象的线下面积': (r'图像|图象|图线', r'与.{0,6}轴.{0,3}围.{0,6}面积|图线下.{0,4}面积'),
        '逆向思维法': (r'逆向思维|逆向法|逆过程|逆向考虑', r'反向|初速度为零|初速度为0|末速度|反过来'),
        '几何方法': (r'由几何关系|根据几何关系|利用几何关系', r'相似三角形|勾股定理|正弦定理|余弦定理'),
        '微元法': (r'微元法|取.{0,6}微元|取极短.{0,5}时间', r'累加|积分|求和|极短时间内|微小位移'),
        '等效法': (r'等效法|等效替代|等效为', r'等效电阻|等效重力|等效电源|等效加速度'),
        '比例法': (r'利用比例法|根据比例法|采用比例法', r'比值|相除|成正比|成反比'),
        '对称法': (r'由对称性|根据对称性|利用对称性', r'大小相等|方向相反|相互抵消|关于.{1,6}对称'),
        '临界状态的假设': (r'临界状态|临界条件|假设.{0,5}恰好', r'恰好|刚好|临界值|支持力为零'),
    },
}

NEG = re.compile(r'不能|不能用|不成立|不适用|不符合|不满足|不守恒|不正确|不考虑|忽略|无须|不计|不受|无需|没有|并非|错误|说法错|不是|不可|不一定|不需要|排除|未采用|不使用|不涉及')
ALIASES = {'闭合电路的欧姆定律': '闭合电路欧姆定律', '板块模型': '滑块木板模型', '气缸活塞模型': '汽缸活塞模型',
           '整体法与隔离法': '整体法隔离法', '图象法': '图像法', '利用图像的斜率': '利用图象的斜率',
           '利用图像的线下面积': '利用图象的线下面积', '正交分解': '正交分解法'}
COMPILED = {
    kind: {k: tuple(re.compile(pattern) for pattern in v)
           for k, v in ({**LAWS, **rules} if kind == KNOW else rules).items()}
    for kind, rules in SETUPS.items()
}
# Models with generic wording can be suggested for a review, never written.
AMBIGUOUS = {'空气阻力', '摩擦力冲量', '洛伦兹力', '滑动摩擦力', '向心力'}


def _key(s):
    name = re.sub(r'[\s·“”()\-—－_]', '', unicodedata.normalize('NFKC', s))
    return ALIASES.get(name, name)


def _text(raw):
    if not isinstance(raw, str):
        return ''
    def keep_formula(match):
        equation = re.search(r'''\bdata-latex\s*=\s*(["'])(.{1,512}?)\1''', match[0])
        return equation[2] if equation else ' '
    text = re.sub(r'<(?:span|math)\b[^<>]{0,4096}>', keep_formula, raw[:32768])
    text = re.sub(r'</?(?:img|span|math|i|b|u|em|strong|sup|sub|p|br|div|table|td|tr)\b[^<>]*>?', ' ', text)
    text = unescape(re.sub(r'data:[^ ]{32,}|[A-Za-z0-9+/=]{64,}', ' ', text))
    return re.sub(r'\s+', '', text)


def _facts(pattern, fields):
    for label, content in fields:
        for m in pattern.finditer(content):
            start, stop = m.span()
            left = re.split('[，。；;！？]', content[max(0, start-9):start])[-1]
            right = re.split('[，。；;！？]', content[stop:stop+9])[0]
            # A distractor, a negative statement, or an unused method is not proof.
            if NEG.search(left + right) or left.endswith(('非', '不', '无')):
                continue
            yield label, start, stop, label + '「' + m[0] + '」' + content[max(0, start-10):stop+10]


def _evidence(kind, term, fields):
    stem, solution, headings = fields
    law = term in LAWS
    first, second = COMPILED[kind][term]
    where = [solution] if kind == METHOD else [solution, stem] if law else [stem]
    support = [solution] if kind == METHOD else [stem, solution]
    weak = None
    for f in _facts(first, where):
        for g in _facts(second, support):
            if f[0] == g[0] and max(f[1], g[1]) < min(f[2], g[2]):
                continue
            if f[3] == g[3]:
                continue
            strong = term not in AMBIGUOUS
            if law and f[0] != '解析':
                strong = False
            if kind == METHOD and not stem[1]:
                strong = False
            if strong:
                return [f[3], g[3]], True
            weak = [f[3], g[3]], False
        if not weak and term in headings[1]:
            weak = [f[3], '标题「' + term + '」'], False
    return weak



MAGNET = '带电粒子在磁场中的运动'
MOMENTUM = '动量定理的应用'
LINEAR = '线性阻力（f=kv）'
TARGETS = {
    '求速度方向': re.compile(r'(?:(?<!加)(?<!角)速度(?!大小)[的]?(?:方向|与.{0,8}夹角)|运动方向|速率和方向|速度大小(?:和|及|与)方向)'),
    '求路程': re.compile(r'路程|轨迹(?:的)?(?:总)?长度'),
    '求位移': re.compile(r'位移(?!图|随|时间|和时间的关系)'),
    '求时间': re.compile(r'(?:耗时|时间(?![tT\d]|内|后|为|里的|的函数|关系|图|变化|相同))'),
    '求速率': re.compile(r'(?<!平均)(?<!加)(?<!角)(?:速率|速度的?大小)'),
    '求加速度': re.compile(r'(?<!重力)加速度(?!计|时间|图)'),
    '求平均速度': re.compile(r'平均速度'),
    '求动能': re.compile(r'动能(?!定理|守恒|图|变化|的变化|的增量|增量|进行|转化)'),
    '求冲量': re.compile(r'冲量(?!定理|守恒|图)'),
}
CUSTOM = {KNOW: (MAGNET, MOMENTUM), MODEL: (LINEAR, *TARGETS)}
PARTICLE = re.compile(r'带电(?:粒子|微粒|小球|小物块|滑块|质点|体)|电子(?!学|设备|秤|产品|表)|质子|离子|电荷量(?:为|是)|电量为|带(?:正|负)电')
FIELD = re.compile(r'(?<!电)磁场|磁感应强度')
MOTION = re.compile(r'运动|飞入|射入|进入|飞出|速度|速率|偏转|射出|经过|发射')
FORCE = re.compile(r'阻力|阻尼力|黏滞力|粘滞力')
LINEAR_EQ = re.compile(r'(?<![a-zA-Z])(?:f|F|F阻|f阻|阻力)(?:为|大小为|=|＝|:|：)+[-−]?[kK][·×*]?v(?![A-Za-z\d²³^·×*/+_-]|的?平方|的?二次方)|阻力(?:的?大小)?(?:与|和)(?:其|运动)?速(?:度|率)(?:的?大小)?成正比')
USE_MOMENTUM = re.compile(r'(?:根据|应用|由|利用|运用|使用|结合|运用|列|据|用|对.{1,12})动量定理|动量定理(?:可得|得|有|知|列式)')
CHANGE = re.compile(r'动量变化|力的冲量|冲量|阻力|洛伦兹力|碰撞|初速度|末速度|速度变化|作用时间|飞出|射出')
ASK = re.compile(r'(?:(?<!要)(?<!需)(?<!请)(?<!不)求(?:出|解)?|计算|确定|试问|判断|画出|指出|写出|说明|多大|多少|何方向|为什么|？|\?)')
CLAUSE = re.compile(r'[。；;！？?\n]')


def _custom_facts(stem, solution, parts):
    """Match roles separately so one subquestion cannot supply another's verb."""
    facts = {}
    # Separate subquestions sometimes describe unrelated physical systems.
    # Require local evidence that it is the particle that moves in this field.
    for origin, text in parts:
        for particle in _facts(PARTICLE, [(origin, text)]):
            nearby = text[max(0, particle[1]-80):particle[2]+80]
            if re.search(r'霍尔片|霍尔效应|单位体积|环电流|电子数|电路板', nearby):
                continue
            field = next(_facts(FIELD, [(origin, nearby)]), None)
            motion = next(_facts(MOTION, [(origin, nearby)]), None)
            if field and motion:
                facts[MAGNET] = [particle[3], field[3]]
                break
        if MAGNET in facts:
            break
    force = next(_facts(FORCE, [stem]), None)
    # Normalize only the notation of an explicitly stated drag law.
    def formula(src):
        t = re.sub(r'\\(?:mathrm|mathit|mathbf|vec|text|left|right|,|;|!)', '', src[1])
        t = re.sub(r'\\(?:cdot|times)', '·', t)
        t = unicodedata.normalize('NFKC', t).translate(str.maketrans('', '', '{}$'))
        return src[0], t
    equation = next(_facts(LINEAR_EQ, [formula(stem), formula(solution)]), None)
    if force and equation:
        facts[LINEAR] = [force[3], equation[3]]
    derivation = next(_facts(USE_MOMENTUM, [solution]), None)
    condition = next(_facts(CHANGE, [stem, solution]), None)
    if derivation and condition:
        facts[MOMENTUM] = [condition[3], derivation[3]]
    if not re.search(r'小球|物体|物块|粒子|离子|质子|电子|小车|汽车|滑块|木块|木板|小船|滑板|导体棒|物质|飞船|磁场|平抛|运动|追赶|碰撞|质量|弹簧|摩擦|动点|速度|速率|轨道|做功|电荷', stem[1]):
        return facts
    for origin, text in parts:
        for clause in CLAUSE.split(text):
            demand = ASK.search(clause)
            inherited = origin.startswith('小题') and re.search(r'(?:求|计算|确定|试问)[：:]?$', parts[0][1])
            if not demand and inherited and len(clause) < 80 and not re.search(r'已知|若|设|给定|不计', clause):
                demand = re.match(r'^', clause)
            if not demand or NEG.search(clause[max(0, demand.start()-6):demand.end()]):
                continue
            for label, cue in TARGETS.items():
                target = cue.search(clause, demand.end())
                if not target and demand[0] in ('多大', '多少', '何方向'):
                    target = cue.search(clause, 0, demand.start())
                if not target or target.start()-demand.end() > 84:
                    continue
                context = clause[max(0, target.start()-10):target.start()]
                if re.search(r'已知|给定|忽略|不计|不用|不要求|不求|无需|不要', context):
                    continue
                suffix = clause[target.end():target.end()+10]
                if re.match(r'(为|是|等于)(?!多少|多大)|下的|时|内|后|随|与.{0,5}关系|的函数|的图|的比|之比|所需|需要|所用|达到|变为|相同|不变', suffix):
                    continue
                if label == '求速度方向' and re.search(r'沿|与.+相反', clause[target.end():target.end()+8]):
                    continue
                proof = clause[max(0, target.start()-12):target.end()+6]
                facts[label] = [origin + '设问「' + proof + '」', '题干「' + stem[1][:32] + '」']
    return facts


def _catalog(taxonomy):
    systems = {kind: [s.get('id') for s in taxonomy['taxonomy_systems']
                      if s.get('subject') == '物理' and s.get('name') == kind
                      and s.get('id') and not s.get('deleted')] for kind in KINDS}
    nodes = [n for n in taxonomy['taxonomy_nodes'] if n.get('id') and not n.get('deleted')]
    id_counts = Counter(n['id'] for n in nodes)
    rules = defaultdict(list)
    for kind, ids in systems.items():
        for sid in ids:
            group = {n['id']: n for n in nodes if n.get('system_id') == sid}
            for node in group.values():
                name = node.get('name')
                if not isinstance(name, str) or not name or len(name) > 100:
                    continue
                term = _key(name)
                current, seen = node, set()
                while current and len(seen) < 32:
                    nid = current['id']
                    if nid in seen or id_counts[nid] != 1:
                        break
                    seen.add(nid)
                    parent = current.get('parent_id')
                    if not parent:
                        rules[kind, term].append((sid, node, len(ids) == 1))
                        break
                    current = group.get(parent)
    for kind, labels in CUSTOM.items():
        for label in labels:
            if len(systems[kind]) == 1 and not rules[kind, _key(label)] and kind == MODEL:
                rules[kind, _key(label)].append((systems[kind][0], {'name': label, 'id': None}, False))
    return rules



# Cross-check specific concepts present in a live catalog without converting
# linguistic similarity into permission to write. Rare anchors are indexed once.
GENERAL = re.compile(r'(?:的|和|与|及|相关|基础|基本|常见|综合|内容|计算|理解|应用|分析|问题|公式|实验|过程|方法|模型|推导|定义|研究|概念|测量|验证|利用|探究|判断|求解|其他|规律|简单|典型|一般|解答|物理|关系|条件|原理|变化|现象|设计|作用|大小|方向|小题|题型|知识点|意义|有关|特点|初步|表达式|表示|描述|不同|同一|运动|物体|图像|解题|类型|技巧|使用|重要|要点|注意事项|因素|影响|题目|专题|第[一二三四五六七八九十]+章|[^\u4e00-\u9fff])')


def _dynamic_index(rules):
    index = defaultdict(list)
    for (kind, name), rows in rules.items():
        if name in COMPILED[kind] or name in {_key(k) for k in CUSTOM.get(kind, ())}:
            continue
        pieces = [s for s in GENERAL.split(name) if 3 <= len(s) <= 22 and len(s)*3 >= len(name)*2]
        if not pieces:
            continue
        if len(name) <= 24 and len(''.join(pieces)) >= 3:
            pieces.append(name)
        for word in set(pieces):
            index[word[:3]].append((kind, name, word, rows))
    return index


def _advisory(index, fields):
    text = [_key(s) for _, s in fields]
    entries = {}
    prefixes = {s[i:i+3] for s in text[:2] for i in range(len(s)-2)}
    for prefix in sorted(prefixes.intersection(index)):
        for kind, name, word, rows in index[prefix]:
            if len(word) < len(name) and sum(1 for x in index[prefix] if x[2] == word) > 2:
                continue
            facts = []
            for i, s in enumerate(text):
                p = s.find(word)
                if p < 0 or NEG.search(s[max(0, p-5):p+len(word)+5]):
                    continue
                facts.append((i, fields[i][0] + '「' + s[max(0, p-9):p+len(word)+9] + '」'))
            if len(facts) < 2 or (kind == METHOD and not any(i == 1 for i, _ in facts)):
                continue
            for sid, node, _ in rows[:3]:
                score = (int(word == name), len(word), len(facts))
                k = (sid, node['id'])
                if k not in entries or entries[k][0] < score:
                    entries[k] = (score, dict(system_id=sid, node_id=node['id'], kind=kind, name=node['name'],
                                             evidence=[e for _, e in facts[:2]], eligible=False))
    return [row for _, row in sorted(entries.values(), key=lambda r: (r[0], r[1]['name']), reverse=True)[:8]]

def suggest_batch(taxonomy, items):
    if not isinstance(items, list) or len(items) > 2000:
        raise ValueError('单批最多 2000 题')
    rules = _catalog(taxonomy)
    advisory = _dynamic_index(rules)
    catalog_rules = rules
    fixed = {(k, _key(t)) for k, labels in CUSTOM.items() for t in labels}
    rules = {(k,t): rows for (k,t),rows in rules.items() if t in COMPILED[k] or (k,t) in fixed}
    proposals = []
    for item in items:
        result = []
        proposals.append(result)
        if not isinstance(item, dict) or item.get('subject', '物理') not in ('物理', 'physics'):
            continue
        # Do not use distractors, short answers, category lists or other questions.
        stem = re.split(r'【(?:答案|解析|详解)】|(?:^|[\s。])A[.．、]', str(item.get('stem') or '')[:32768])[0]
        parts = [('题干', _text(stem))]
        subs = item.get('sub_questions') or []
        if isinstance(subs, list):
            for i, sub in enumerate(subs[:32], 1):
                if not isinstance(sub, dict):
                    continue
                subtext = _text(sub.get('stem') or sub.get('content'))[:1200]
                if subtext:
                    parts.append((f'小题{i}', subtext))
        analysis = _text(item.get('analysis'))
        hs = item.get('headings')
        headings = [_text(x) for x in hs[:10]] if isinstance(hs, list) else []
        fields = [('题干', '。'.join(text for _, text in parts)), ('解析', analysis), ('标题', '|'.join(headings + [_text(item.get('topic'))]))]
        if not fields[0][1]:
            continue
        custom = {_key(k): (v, True) for k, v in _custom_facts(*fields[:2], parts).items()}
        for (kind, term), rows in rules.items():
            proof = _evidence(kind, term, fields) if term in COMPILED[kind] else custom.get(term)
            if not proof:
                continue
            evidence, eligible = proof
            for sid, node, unique_system in rows[:4]:
                result.append(dict(system_id=sid, node_id=node['id'], kind=kind, name=node['name'],
                                   evidence=evidence, eligible=eligible and unique_system and len(rows) == 1))
                if node['id'] is None:
                    result[-1]['missing'] = True
        result.extend(_advisory(advisory, fields))
        # Composite evidence is a cross-reference, never a new write rule.
        mix = combos.classify(fields[0][1])
        if mix:
            seen = {(r['system_id'], r['node_id']) for r in result}
            for name in combos.terms(mix):
                for kind in (MODEL, KNOW):
                    for sid, node, _ in catalog_rules.get((kind, _key(name)), [])[:3]:
                        if not node['id'] or (sid, node['id']) in seen:
                            continue
                        seen.add((sid, node['id']))
                        result.append(dict(system_id=sid, node_id=node['id'], kind=kind,
                                           name=node['name'], eligible=False,
                                           evidence=['涉及模型 ' + '、'.join(mix)]))
        counts = Counter(r['kind'] for r in result if r['eligible'] and r['name'] not in TARGETS)
        for row in result:
            if counts[row['kind']] > 6:
                row['eligible'] = False
    return proposals


def main():
    raw = sys.stdin.buffer.read(LIMIT+1)
    if len(raw) > LIMIT:
        return 2
    try:
        payload = json.loads(raw.decode('utf-8-sig'))
        proposals = suggest_batch(payload['taxonomy'], payload['items'])
        encoded = json.dumps({'proposals': proposals}, ensure_ascii=False).encode('utf-8')
    except (ValueError, TypeError, KeyError, AttributeError, RecursionError):
        return 2
    if len(encoded) > LIMIT:
        return 2
    sys.stdout.buffer.write(encoded)
    return 0


if __name__ == '__main__':
    sys.exit(main())
