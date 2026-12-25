"""neighbor.py 按词形停用的纯函数检查（不加载模型）：~/exp/venv/bin/python -I neighbor_test.py"""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import neighbor as N
from senseform import fold_form

entries = {'w:develop': {'senses': [{'senseId': 'w:develop#s1'}, {'senseId': 'w:develop#s2', 'form': 'developed'}]}}
meta = [{'e': 'w:develop', 's': 'w:develop#s1', 'src': 'legacy'},
        {'e': 'w:develop', 's': 'w:develop#s2', 'src': 'agent', 'f': 'developed'},
        {'e': 'w:develop', 's': 'w:develop#s1', 'src': 'agent', 'f': 'developed'},
        {'e': 'w:develop', 's': 'w:develop#s1', 'src': 'legacy'}]
by = {'w:develop': [0, 1, 2, 3]}
# developed 没放回：停用，交 Agent
assert N.candidate_rows({'candidates': ['w:develop'], 'surface': 'Developed'}, entries, by, meta, set()) is None
# 放回后只用 f=developed 的 agent/editor 行，legacy 不用
assert N.candidate_rows({'candidates': ['w:develop'], 'surface': 'developed'}, entries, by, meta, {('w:develop', 'developed')}) == [1, 2]
# 别的词形：去掉 form 义项的样本
assert N.candidate_rows({'candidates': ['w:develop'], 'surface': 'develops'}, entries, by, meta, set()) == [0, 2, 3]
# 没有 form 义项的词条照旧
assert N.candidate_rows({'candidates': ['w:other'], 'surface': 'x'}, {}, {'w:other': [0]}, meta, set()) == [0]
# 放回后别的词形仍排除 form 义项的样本
assert N.candidate_rows({'candidates': ['w:develop'], 'surface': 'develops'}, entries, by, meta, {('w:develop', 'developed')}) == [0, 2, 3]
# 歧义组：一个候选的 form 没放回 → 整处停用；放回后其他候选也只用带 f 的 agent/editor 行
meta2 = meta + [{'e': 'w:other', 's': 'w:other#s1', 'src': 'legacy'}, {'e': 'w:other', 's': 'w:other#s1', 'src': 'agent', 'f': 'developed'}]
by2 = {'w:develop': [0, 1, 2, 3], 'w:other': [4, 5]}
group = {'candidates': ['w:develop', 'w:other'], 'surface': 'developed'}
assert N.candidate_rows(group, entries, by2, meta2, set()) is None
assert N.candidate_rows(group, entries, by2, meta2, {('w:develop', 'developed')}) == [1, 2, 5]
# 英美拼写：英式 form organised 也挡住美式 organized
org = {'w:organise': {'senses': [{'senseId': 'w:organise#s1'}, {'senseId': 'w:organise#s3', 'form': 'organised'}]}}
cen = {'w:centre': {'senses': [{'senseId': 'w:centre#s1'}, {'senseId': 'w:centre#s5', 'form': 'centred', 'formAlts': ['centered']}]}}
assert N.candidate_rows({'candidates': ['w:centre'], 'surface': 'centered'}, cen, {'w:centre': []}, [], set()) is None
assert N.candidate_rows({'candidates': ['w:organise'], 'surface': 'Organized'}, org, {'w:organise': []}, [], set()) is None
for a, b in [('organised', 'organized'), ('neighbouring', 'neighboring'), ('laboured', 'labored'), ('travelled', 'traveled')]:
    assert fold_form(a) == fold_form(b), (a, b)
print('ok neighbor form rows')
# 撤下的义项（BUB-561）：投票前换成去处，票合在一起；没有去处的留着投票
import numpy as np
moves = {'w:feeling#s6': 'w:feel#s1', 'w:found#s7': None}
lib = [{'e': 'w:feeling', 's': 'w:feeling#s6', 'src': 'legacy'}] * 6 + [{'e': 'w:feel', 's': 'w:feel#s1', 'src': 'agent'}] * 6 + [{'e': 'w:found', 's': 'w:found#s7', 'src': 'legacy'}]
moved = N.move_meta(lib, moves)
assert [m['s'] for m in moved] == ['w:feel#s1'] * 12 + ['w:found#s7'] and moved[0]['e'] == 'w:feel'
assert lib[0]['s'] == 'w:feeling#s6', 'the stored rows stay as they are'
q = np.ones(4, np.float32) / 2
V = np.tile(q, (12, 1))
assert N.decide(q, list(range(12)), V, lib) is None, 'split votes used to miss'
assert N.decide(q, list(range(12)), V, moved) is None, 'a sense with fewer than 20 samples goes to the Agent'
few, enough = N.MIN_SAMPLES - 1, N.MIN_SAMPLES
assert N.decide(q, list(range(few)), np.tile(q, (few, 1)), moved[:1] * few) is None
assert N.decide(q, list(range(enough)), np.tile(q, (enough, 1)), moved[:1] * enough) == ('w:feel#s1', 10)
print('ok neighbor moved senses')
