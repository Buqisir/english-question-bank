"""按词形停用的词形比较（规划 12-20），和 shared/paper-dictionary/formOnlySenseMatch.mjs 同一规则；
verify-otter-sense-queue.mjs 拿同一批词对拍 fold_form 与 foldForm。不依赖 numpy，CI 能跑。"""
import json
import os
import re

MOVES_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), '../../../server/paper-dictionary/otter-data/sense-moves.json')


def fold_form(word):
    """兜底的英美拼写折叠，和 shared/paper-dictionary/formOnlySenseMatch.mjs 的 foldForm 同一规则（verify 对拍）。"""
    w = (word or '').strip().lower().replace('our', 'or')
    w = re.sub(r'is(e|ed|es|ing|ation|ations)$', r'iz\1', w)
    return re.sub(r'([aeiou])ll(ed|ing|er)$', r'\1l\2', w)


def form_matches(sense, surface):
    """和 formOnlySenseMatch.mjs 的 formMatches 一样：等于 form、在 formAlts（词条自己的拼写变体换出的写法）里，或折叠后相等。"""
    word = (surface or '').strip().lower()
    form = sense.get('form')
    if not form or not word:
        return False
    return form == word or word in (sense.get('formAlts') or []) or fold_form(form) == fold_form(word)


def read_moves(path=MOVES_FILE):
    """sense-moves.json 的 moves 表：撤下的义项 → 去处（None = 没有去处）。"""
    with open(path, encoding='utf-8') as f:
        return json.load(f)['moves']


def live_row(meta, moves):
    """样本库的一行按 moves 换到现在的义项；撤下的义项不参与近邻投票（BUB-561）。
    同词条合并、agent/editor 判的行跟到去处；legacy 的跨词条行和没有去处的行返回 None（不用）。"""
    if meta['s'] not in moves:
        return meta
    target = moves[meta['s']]
    if target is None:
        return None
    entry = target.split('#')[0]
    if entry != meta['e'] and meta.get('src') not in ('agent', 'editor'):
        return None
    return {**meta, 'e': entry, 's': target}
