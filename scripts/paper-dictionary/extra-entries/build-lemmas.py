#!/usr/bin/env python3
"""Rebuild shared/paper-dictionary/data/ecdict-lemmas.json from ECDICT (MIT).

Download first (raw files, the GitHub zip is not reachable from cloud sessions):
  curl -LO https://raw.githubusercontent.com/skywind3000/ECDICT/master/ecdict.csv
  curl -LO https://raw.githubusercontent.com/skywind3000/ECDICT/master/lemma.en.txt
Then: python3 -I build-lemmas.py ecdict.csv lemma.en.txt

Keeps inflected form -> lemma where no otter entry already lists the form and the lemma is a
common word (BNC/COCA rank <= 40000 or an exam tag), so the file stays under 1 MB. A form that is
itself a more common word than its lemma is left alone (stove is not "stave", data not "datum").
"""
import csv, glob, hashlib, json, re, sys, datetime, os

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..'))
csv.field_size_limit(10 ** 8)
ok = re.compile(r"^[a-z][a-z'-]*[a-z]$")
ecdict_path, lemma_path = sys.argv[1], sys.argv[2]
rows = {r['word']: r for r in csv.DictReader(open(ecdict_path, encoding='utf-8')) if ok.match(r['word'])}

def rank(word):
    r = rows.get(word)
    if not r:
        return 10 ** 9, False
    values = [int(x) for x in (r['frq'], r['bnc']) if x not in ('', '0')]
    return (min(values) if values else 10 ** 9), bool(r['tag'])

useful = lambda w: w in rows and rows[w]['translation'] and (rank(w)[0] <= 40000 or rank(w)[1])
lemmas = {}
for word, r in rows.items():
    if not useful(word):
        continue
    for part in r['exchange'].split('/'):
        kind, _, form = part.partition(':')
        # A form that is itself a more common word keeps its own entry (stove is not "stave", data not "datum").
        if kind in ('p', 'd', 'i', '3', 's', 'r', 't') and ok.match(form) and form != word \
                and not (useful(form) and rank(form)[0] <= rank(word)[0]):
            lemmas.setdefault(form, word)
for line in open(lemma_path, encoding='utf-8'):
    if line.startswith(';') or '->' not in line:
        continue
    head, forms = line.split('->')
    lemma = head.split('/')[0].strip()
    if useful(lemma):
        for form in forms.strip().split(','):
            form = form.strip()
            if ok.match(form) and form != lemma and "'" not in form \
                    and not (useful(form) and rank(form)[0] <= rank(lemma)[0]):
                lemmas.setdefault(form, lemma)
known = set()
for path in glob.glob(os.path.join(ROOT, 'server/paper-dictionary/otter-data/entries/*.json')):
    entry = json.load(open(path, encoding='utf-8'))
    if entry.get('kind') == 'phrase':
        continue
    for word in [entry['headword'], *entry.get('variants', []), *(f['form'] for f in entry.get('forms', []))]:
        known.add(word.lower())
digest = lambda p: hashlib.sha256(open(p, 'rb').read()).hexdigest()[:16]
out = {
    'source': 'ECDICT (https://github.com/skywind3000/ECDICT), MIT License, Copyright (c) Linwei. '
              f'ecdict.csv exchange field + lemma.en.txt, built {datetime.date.today()} '
              f'(ecdict.csv sha256 {digest(ecdict_path)}..., lemma.en.txt {digest(lemma_path)}...)',
    'note': 'Inflected form -> lemma, only forms no otter entry lists. Built by scripts/paper-dictionary/extra-entries/build-lemmas.py.',
    'lemmas': dict(sorted((f, l) for f, l in lemmas.items() if f not in known)),
}
target = os.path.join(ROOT, 'shared/paper-dictionary/data/ecdict-lemmas.json')
open(target, 'w', encoding='utf-8').write(json.dumps(out, ensure_ascii=False, separators=(',', ':')) + '\n')
print(len(out['lemmas']), 'lemmas ->', target)
