"""neighbor.py 按词形停用的纯函数检查（不加载模型）：~/exp/venv/bin/python -I neighbor_test.py"""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import neighbor as N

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
print('ok neighbor form rows')
