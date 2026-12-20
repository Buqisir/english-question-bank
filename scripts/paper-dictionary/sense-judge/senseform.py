"""按词形停用的词形比较（规划 12-20），和 shared/paper-dictionary/formOnlySenseMatch.mjs 同一规则；
verify-otter-sense-queue.mjs 拿同一批词对拍 fold_form 与 foldForm。不依赖 numpy，CI 能跑。"""
import re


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
