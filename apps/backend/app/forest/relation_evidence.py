"""Evidence policy shared by both automatic cross-course suggestion routes."""

import re
import unicodedata

EVIDENCE_RULES = (
    '先判断是否存在实质知识联系，再给通过的关系评分。没有最低数量要求，允许全部不连，'
    '此时输出 {"relations":[]}。只保留两端正文均有依据的先修、实际应用或共同推导。'
    '用具体概念说明一端的定义、条件、方法或结论如何用于另一端的推导、解释或求解。'
    'related 也必须说明具体知识如何迁移，不能作为兜底。标题、术语、符号、公式外形或计算形式相似均不够。'
    '例如有权码的加权求和与最小二乘的残差平方和都含求和符号，这不是关联。'
    '仅能类比、没有实质依赖或依据不足的候选直接省略，不要作为低分关系输出。'
)

# A high importance score cannot override the model's own rejection of an edge.
_DISCLAIMER = re.compile(
    r"(?:无|没有|不存在|缺乏|缺少|不构成|未体现|未形成)"
    r"(?:任何|明确|直接|具体|实质性?|实际|真正|内在|知识|概念|方法|先修|逻辑|上|的){0,5}"
    r"(?:依赖|联系|关联|关系|衔接|应用关系)"
    r"|(?:证据|依据)(?:并不充分|不足|不充分)|(?:缺乏|缺少)(?:充分|明确|直接)?(?:的)?(?:证据|依据)"
    r"|(?<![不非])(?:仅仅?|只是|只有|纯属|不过是|限于)(?:有|是|为|存在|在|可|能|具有|属于|限于)?"
    r"(?:表面|形式|结构|概念|公式|符号|术语|字面|数学|上|的|层面){0,5}(?:类比|相似|类似|巧合)"
)
_RESEMBLANCE = re.compile(
    r"(?:形式|外形|表面|符号|写法|字面|名称|术语|标题|公式结构)(?:上|的|较为|很|大致|有些|高度|十分|近似)*"
    r"(?:相似|相同|类似|相近|一致|类比)"
)
_TRANSFER = re.compile(r"用于|用来|运用|应用|利用|借助|基于|推导|推出|导出|求解|依赖|前提|先修|基础|特例|推广")


def is_superficial_relation(reason: str) -> bool:
    """Reject explicit disclaimers and comparisons with no stated transfer of knowledge."""
    text = re.sub(r"\s+", "", unicodedata.normalize("NFKC", reason))
    return bool(_DISCLAIMER.search(text) or (_RESEMBLANCE.search(text) and not _TRANSFER.search(text)))
