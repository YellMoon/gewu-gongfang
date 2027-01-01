"""Question-specific physics combinations. All results are advisory.

Each question has a set of participating models. Conditions, time order,
targets and solution methods are not separate combination labels.
"""
import re
import unicodedata


def named(headings):
    return any(re.search(r'组合模型|模型组合|多模型|复合模型|组合问题|组合运动|综合模型', h) for h in headings)


def classify(raw):
    # Use only the question. The caller keeps the original paragraph as identity.
    s = unicodedata.normalize('NFKC', raw[:16384])
    s = re.split(r'【(?:答案|解析|详解)】|(?:^|[\s。])A[.、]', s)[0]
    s = re.sub(r'\s+', '', s).replace('鈄面', '斜面')
    s = re.sub(r'(?:没有|不会|不再|未曾?|避免|忽略|不计|不|无)(?:发生|产生|考虑|出现|与.{1,6}发生)?'
               r'(?:弹性碰撞|碰撞|相撞|弹簧作用|弹簧|磁场|电场|平抛运动|自由落体)', '', s)
    parts = []

    def has(pattern):
        return bool(re.search(pattern, s))

    def include(name, *patterns):
        if all(has(p) for p in patterns):
            parts.append(name)
            return True
        return False

    body = r'物块|滑块|木块|小块|小球|质点|铁块|金属块|钢珠|铜球|小物体|小滑块'
    support = r'木板|长板|滑板|平板车|车厢板|小车|薄板'
    relative = (r'滑上|滑离|滑到|滑动|滑下|滑向|冲上|相对|车厢板|动摩擦因数|'
                r'(?:物块|滑块|木块).{0,20}(?:左端|右端)|(?:左端|右端).{0,20}(?:物块|滑块|木块)')
    released = has(r'断开.{0,10}连接|解除.{0,6}(?:连接|固定)|撤去.{0,5}约束')
    spring = include('弹簧', r'弹簧(?!测力计|秤|振子实验)', r'压缩|挤压|形变|弹性势能|弹性限度|原长|劲度|伸长|自由端|自由长度|固定.{0,5}轻?弹簧|弹簧.{0,32}(?:相连|连接|作用|锁定|发射)')
    # A frictionless support released while the spring is compressed need not
    # introduce a second, independent block-on-board model.
    support_only = (spring and released and has(r'(?:下表面|上下表面|板面|表面).{0,3}均光滑')
                    and not has(r'动摩擦因数|粗糙'))
    if not support_only:
        include('板块', support, body, relative)
    arc = include('圆弧轨道', r'圆弧|圆(?:形|管)?轨道', r'半径|顶端|轨道|滑上|沿.{0,5}圆弧|冲上|圆弧面',
                  r'光滑|粗糙|滑块|木板|滑上|小[球车]|物块|滑下|槽|圆弧形导轨|圆管轨道|圆弧轨道|竖直圆')
    if not arc:
        include('曲面槽', r'凹槽|曲面槽', r'滑上|滑入|冲上|上升|爬升')
    include('碰撞', r'碰撞|正碰|相撞|撞上|撞击|对碰|碰后|碰前|嵌入|打入.{0,6}木块')
    include('斜面', r'斜面|斜坡|倾斜.{0,6}直轨道|斜直轨道', r'滑上|下滑|滑下|斜面上|倾角|冲上|沿.{0,8}斜面')
    include('传送带', r'传送带|传输带|输送带', r'滑|运动|传动|速度|转动|放上')
    include('平抛', r'(?<!类)平抛|水平(?:向[左右])?抛出|沿水平方向抛出')
    include('斜抛', r'斜抛|斜向[上下](?:方)?抛出|斜[上下]抛')
    include('自由落体', r'自由落体|自由下落|自由落下|(?:高于|正上方).{0,18}(?:无初速|由静止).{0,5}释放', r'落|小球|物块|入轨')
    include('摆球', r'单摆|摆球|摆锤|悬点', r'摆动|摆到|最低点|摆长|偏角')
    particle = r'带电粒子|带[正负]电|质子|电子(?!秤|设备|电路)|离子|带电小球|带电微粒|带电体|电荷量'
    include('带电粒子在电场中运动', particle, r'电场(?!力做功的特点)|(?<!磁)场强', r'运动|射入|偏转|加速|进入|穿过|静止释放')
    include('带电粒子在磁场中运动', particle, r'磁场|磁感应强度', r'运动|射入|偏转|速度|进入|穿过|做圆周')
    include('导体棒切割磁感线', r'金属棒|导体棒|导体杆|金属杆', r'磁场|磁感应强度', r'切割|运动|滑动|拉动|速度')
    include('线框穿越磁场', r'线框|矩形线圈', r'磁场', r'进入|穿过|移出|拉出|滑出')
    return parts if len(parts) >= 2 else []


def group_combinations(items, headings, labels):
    explicit = named(headings)
    return [dict(paragraph=item.get('paragraph'), label=label, components=item.get('combination', []))
            for item, label in zip(items, labels) if explicit or item.get('combination')]


# Only exact aliases in a live tree may appear in the candidate list.
def terms(parts):
    aliases = {
        '平抛': '平抛运动', '斜抛': '斜抛运动', '自由落体': '自由落体运动',
        '碰撞': '碰撞', '板块': '板块模型', '弹簧': '弹簧模型', '圆弧轨道': '圆弧轨道模型',
        '斜面': '斜面模型', '传送带': '传送带模型',
        '带电粒子在电场中运动': '带电粒子在电场中的运动',
        '带电粒子在磁场中运动': '带电粒子在磁场中的运动',
    }
    for part in parts:
        if part in aliases:
            yield aliases[part]


def describe(group):
    for item in group.get('combinations', []):
        models = '、'.join(item['components']) or '待核对原题'
        yield f"涉及模型 · {group['file']} · {item['label']}　{models}"
