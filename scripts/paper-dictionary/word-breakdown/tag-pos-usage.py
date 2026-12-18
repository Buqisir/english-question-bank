# BUB-518：给 promotion-pos-usage.json 标 338 卷里的实际词性（离线，不进 CI）。
#   python -m venv v && v/bin/pip install spacy && v/bin/pip install --no-deps en_core_web_sm-3.8.0（huggingface.co/spacy/en_core_web_sm）
#   v/bin/python tag-pos-usage.py promotion-scope.json big-inv-338papers.json out.json，再套上 note 写进 promotion-pos-usage.json
import json, sys, collections, spacy
scope = json.load(open(sys.argv[1]))
words = {r['word'] for r in scope['words']}
d = json.load(open(sys.argv[2]))
nlp = spacy.load('en_core_web_sm', disable=['ner'])
MAP = {'ADV':'adv','NOUN':'noun','PROPN':'noun','ADJ':'adj','VERB':'verb','ADP':'prep','CCONJ':'conj','SCONJ':'conj','PRON':'pron','NUM':'num','INTJ':'intj','DET':'det'}
out = collections.defaultdict(lambda: {'real': collections.Counter(), 'all': collections.Counter()})
texts = [(g['materialText'] or '', g['sourceType'] == '真题') for g in d]
for doc, real in nlp.pipe(((t, r) for t, r in texts), as_tuples=True, batch_size=64):
    for t in doc:
        lo, le = t.text.lower(), t.lemma_.lower()
        w = lo if lo in words else (le if le in words else None)
        if not w: continue
        p = MAP.get(t.pos_)
        if not p: continue
        out[w]['all'][p] += 1
        if real: out[w]['real'][p] += 1
json.dump({w: {k: dict(v) for k, v in c.items()} for w, c in sorted(out.items())}, open(sys.argv[3], 'w'), ensure_ascii=False, indent=0)
print(len(out))
