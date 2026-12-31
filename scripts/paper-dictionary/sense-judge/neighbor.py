#!/usr/bin/env python3
"""獭獭词典判义近邻（第 4 期）。离线运行，不上生产服务器。

上下文向量：bert-base-uncased（固定版本）最后 4 层之和，目标词各子词取平均，归一化，int8 存。
采纳规则 B（2026-12-10 盲测，规划线程验收）：同词条已判样本里找 10 个近邻；
  判成该词最常见义项要 10 票全同，判成其余义项要 ≥9 票，且都要与义项中心向量的判断一致。
规则 D（2026-12-21，指导验收线程定，在 B 上再加两道「不判」）：
  ①样本不到 9 条的义项凑不满票、永远选不出；它最像的样本和第 10 近邻只差 ≤0.04 就不判，交 Agent。
  ②选中的义项中心和第二名中心的相似度差 ≤0.06 也不判。
  ③选中的义项在样本库里不到 20 条也不判，交 Agent（2026-12-24 加）。
  留一卷离线测（样本库里 Agent 判过的实词）：B 96.9% → D 97.8%，约 17% 转 Agent。
样本库只收 agent、editor、legacy 的标注；neighbor、single-sense、legacy-moved 不回灌。

用法：
  neighbor.py judge --queue queue.json --library DIR --out picks.json
  neighbor.py add --rows rows.ndjson --library DIR --source agent   # 把 Agent 新判的行并进样本库
  neighbor.py build --data data.ndjson --vectors emb.npy --moves sense-moves.json --library DIR  # 一次性从导出建库
"""
import argparse, collections, datetime, hashlib, json, os, sys
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sensehold import sense_holds  # noqa: E402
from senseform import form_matches, live_row, read_moves  # noqa: E402  按词形停用的词形比较（不依赖 numpy，verify 对拍）

MODEL = 'bert-base-uncased'
REVISION = '86b5e0934494bd15c9632b12f734a8a67f723594'
RULE = 'neighbor-d-v1'
LIBRARY_SOURCES = {'agent', 'editor', 'legacy'}
K = 10
SEEN_FILE = 'seen-senses.json'
RARE_GAP = 0.04
CENTRE_MARGIN = 0.06
MIN_SAMPLES = 20


def load_model():
    import torch
    from transformers import AutoModel, AutoTokenizer
    # 读题和写回同时算向量时，两边线程数加起来别超过核数，超了会慢十几倍（12-21 实测）。
    torch.set_num_threads(int(os.environ.get('OTTER_SENSE_THREADS') or os.cpu_count() or 1))
    tok = AutoTokenizer.from_pretrained(MODEL, revision=REVISION)
    model = AutoModel.from_pretrained(MODEL, revision=REVISION, output_hidden_states=True).eval()
    return torch, tok, model


def embed(spans):
    """spans: [(sentence, start, end)] with code-point offsets. Returns int8 vectors (n, 768); zero rows when not found."""
    torch, tok, model = load_model()
    by = collections.defaultdict(list)
    for i, (text, _, _) in enumerate(spans):
        by[text].append(i)
    out = np.zeros((len(spans), model.config.hidden_size), dtype=np.int8)
    texts = sorted(by, key=len)
    with torch.inference_mode():
        for at in range(0, len(texts), 32):
            batch = texts[at:at + 32]
            enc = tok(batch, return_tensors='pt', padding=True, truncation=True, max_length=192, return_offsets_mapping=True)
            offsets = enc.pop('offset_mapping').tolist()
            hidden = torch.stack(model(**enc).hidden_states[-4:]).sum(0)
            for bi, text in enumerate(batch):
                for i in by[text]:
                    _, a, b = spans[i]
                    idx = [t for t, (x, y) in enumerate(offsets[bi]) if y > x and x < b and y > a]
                    if not idx:
                        continue
                    v = hidden[bi, idx].mean(0)
                    v = (v / v.norm()).numpy()
                    out[i] = np.clip(np.round(v * 127), -127, 127).astype(np.int8)
    return out


def read_library(path):
    manifest = json.load(open(os.path.join(path, 'manifest.json')))
    vectors, meta = [], []
    for shard in manifest['shards']:
        vectors.append(np.load(os.path.join(path, shard['vectors'])))
        meta += [json.loads(line) for line in open(os.path.join(path, shard['meta']))]
    vectors = np.concatenate(vectors).astype(np.float32) / 127 if vectors else np.zeros((0, 768), np.float32)
    norms = np.linalg.norm(vectors, axis=1, keepdims=True)
    return manifest, vectors / np.maximum(norms, 1e-6), meta


def write_shard(path, vectors, meta, note):
    os.makedirs(path, exist_ok=True)
    manifest_path = os.path.join(path, 'manifest.json')
    manifest = json.load(open(manifest_path)) if os.path.exists(manifest_path) else {
        'schema': 'otter-sense-library-v1', 'model': MODEL, 'revision': REVISION, 'pooling': 'last4-sum-mean-subwords',
        'dtype': 'int8/127', 'rule': RULE, 'disabled': False, 'shards': []}
    n = len(manifest['shards'])
    name = f'shard-{n:04d}'
    np.save(os.path.join(path, name + '.npy'), vectors)
    with open(os.path.join(path, name + '.ndjson'), 'w') as f:
        for m in meta:
            f.write(json.dumps(m, ensure_ascii=False) + '\n')
    digest = hashlib.sha256(open(os.path.join(path, name + '.npy'), 'rb').read()).hexdigest()
    manifest['shards'].append({'vectors': name + '.npy', 'meta': name + '.ndjson', 'count': len(meta), 'sha256': digest,
                               'note': note, 'createdAt': datetime.datetime.now(datetime.timezone.utc).isoformat()})
    manifest['count'] = sum(s['count'] for s in manifest['shards'])
    json.dump(manifest, open(manifest_path, 'w'), ensure_ascii=False, indent=2)
    return manifest


def move_meta(meta, moves):
    """撤下的义项（BUB-561，sense-moves.json）：投票之前就按 live_row 把样本换到去处，免得 feeling#s6 和 feel#s1 分开计票；
    legacy 的跨词条行不可靠，返回 None（不用）。没有去处的样本留着参加投票，投中它的处交 Agent；直接删掉会让其余义项虚高。
    样本库原文件不改，行号不变。"""
    return [live_row(m, moves) if moves.get(m['s']) else m for m in meta]


def decide(query, rows, vectors, meta):
    """Rule D over library rows of the candidate entries. Returns (senseId, votes) or None."""
    if len(rows) < 3:
        return None
    rows = np.array(rows)
    labels = [meta[r]['s'] for r in rows]
    sims = vectors[rows] @ query
    top = np.argsort(-sims)[:K]
    votes = collections.Counter(labels[t] for t in top)
    best, count = votes.most_common(1)[0]
    majority = collections.Counter(labels).most_common(1)[0][0]
    if count < (K if best == majority else K - 1) or len(top) < K:
        return None
    counts = collections.Counter(labels)
    if counts[best] < MIN_SAMPLES:
        return None
    tenth = float(sims[top[-1]])
    if any(counts[labels[i]] < K - 1 and labels[i] != best and tenth - float(sims[i]) <= RARE_GAP for i in range(len(labels))):
        return None
    centre = {}
    for sense in set(labels):
        mask = np.array([label == sense for label in labels])
        c = vectors[rows[mask]].mean(0)
        centre[sense] = float((c / max(np.linalg.norm(c), 1e-6)) @ query)
    if max(centre, key=centre.get) != best:
        return None
    if any(centre[best] - value <= CENTRE_MARGIN for sense, value in centre.items() if sense != best):
        return None
    return best, count


def form_senses(entries, entry_id):
    """带 form 的义项（只用于某个词形，规划 12-20）。"""
    return [s for s in ((entries.get(entry_id) or {}).get('senses') or []) if s.get('form')]


def candidate_rows(item, entries, by_entry, meta, released):
    """这一处近邻投票用的样本行；返回 None 表示按词形停用，交 Agent。
    表面形式是某个候选词条的 form：没放回（manifest.releasedForms）就停用；放回了只用 f 等于这个词形的 agent/editor 行。
    表面形式是别的词形：去掉 form 义项的样本（它们只属于那个词形）。"""
    surface = (item.get('surface') or '').lower()
    hits = [entry for entry in item['candidates'] if surface and any(form_matches(sense, surface) for sense in form_senses(entries, entry))]
    released_here = {entry for entry in hits
                     if any(e == entry and any(form_matches(sense, f) for sense in form_senses(entries, entry)
                                               if form_matches(sense, surface)) for e, f in released)}
    if set(hits) - released_here:
        return None
    if hits:
        # 放回的词形：整处（歧义组的其他候选也算）只用 f 是这个词形的 agent/editor 行，免得 legacy 样本盖过新样本。
        def same_form(r):
            f = meta[r].get('f')
            return bool(f) and any(form_matches(sense, f) and form_matches(sense, surface)
                                   for entry in hits for sense in form_senses(entries, entry))
        return [r for entry in item['candidates'] for r in by_entry.get(entry, [])
                if meta[r]['src'] in ('agent', 'editor') and same_form(r)]
    rows = []
    for entry in item['candidates']:
        fs = {sense['senseId'] for sense in form_senses(entries, entry)}
        rows += [r for r in by_entry.get(entry, []) if meta[r]['s'] not in fs]
    return rows


def cmd_judge(args):
    queue = json.load(open(args.queue))
    items = queue['items']
    moves = json.load(open(args.moves)) if args.moves else read_moves()
    moved = collections.Counter()
    picks, rest = [], []
    library = None
    if args.library and os.path.exists(os.path.join(args.library, 'manifest.json')):
        library = read_library(args.library)
        if library[0].get('disabled'):
            print('样本库已停用（manifest disabled），近邻不判', file=sys.stderr)
            library = None
    spans = []
    for item in items:
        text, a, b = item.get('sentenceText') or '', item['start'], item['end']
        ok = ''.join(list(text)[a:b]).lower() == (item.get('surface') or '').lower()
        spans.append((text, a, b) if ok else ('', 0, 0))
    if args.vectors:  # 重判已读过的卷（rejudge）：向量上次算过，直接用
        vectors = np.load(args.vectors)
        if len(vectors) != len(items):
            sys.exit(f'{args.vectors} 有 {len(vectors)} 行，题目 {len(items)} 处，对不上')
    else:
        vectors = embed(spans) if library is not None and items else np.zeros((len(items), 768), np.int8)
    by_entry = collections.defaultdict(list)
    held = set()
    released = set()
    new_held, once_single = {}, []
    entries = queue.get('entries') or {}
    if library is not None:
        manifest, lib_vectors, lib_meta = library
        lib_meta = move_meta(lib_meta, moves)
        # 近邻停用名单（规划 12-18）：名单里的词条近邻一律不判、交 Agent，与样本数无关；移出名单由人定。
        held = {h['e'] for h in manifest.get('heldEntries', [])}
        # 按词形停用（规划 12-20）：放回的（词条，词形）由规划看过日报后写进 manifest.releasedForms。
        released = {(r['e'], r['form']) for r in manifest.get('releasedForms', [])}
        for r, m in enumerate(lib_meta):
            if m:
                by_entry[m['e']].append(r)
        seen_file = os.path.join(args.library, SEEN_FILE)
        if not os.path.exists(seen_file):
            sys.exit(f'样本库缺 {SEEN_FILE}（已见义项表），认不出新补的义项，不判')
        seen = json.load(open(seen_file))
        new_held, once_single, added = sense_holds(entries, [m for m in lib_meta if m], seen, moves)
        held |= set(new_held)
        if added:
            for entry_id, senses in added.items():
                seen[entry_id] = sorted(set(seen.get(entry_id) or []) | set(senses))
            with open(seen_file + '.tmp', 'w') as f:
                json.dump(seen, f, ensure_ascii=False)
            os.replace(seen_file + '.tmp', seen_file)
    for i, item in enumerate(items):
        anchor = {k: item[k] for k in ('paperId', 'blockKey', 'sentence', 'start', 'end', 'blockHash', 'surface')}
        if item.get('singleSense'):
            picks.append({**anchor, 'entryId': item['candidates'][0], 'senseId': item['singleSense'], 'source': 'single-sense'})
            continue
        # 要重判的处（BUB-604）：新义项没有样本，近邻只会选回旧义项，只交 Agent。服务端也会拒收。
        if item.get('agentOnly') or held.intersection(item['candidates']):
            rest.append(i)
            continue
        if library is not None and spans[i][0] and vectors[i].any():
            query = vectors[i].astype(np.float32) / 127
            query /= max(np.linalg.norm(query), 1e-6)
            rows = candidate_rows(item, entries, by_entry, lib_meta, released)
            if rows is None:
                rest.append(i)
                continue
            hit = decide(query, rows, lib_vectors, lib_meta)
            if hit:
                sense, votes = hit
                if sense in moves:
                    moved['movedNull'] += 1
                    rest.append(i)
                    continue
                picks.append({**anchor, 'entryId': sense.split('#')[0], 'senseId': sense, 'source': 'neighbor', 'rule': RULE, 'votes': votes})
                continue
        rest.append(i)
    np.save(args.out.replace('.json', '') + '.vectors.npy', vectors)
    json.dump({'rule': RULE, 'picks': picks, 'rest': rest, 'moved': dict(moved),
               'newSenseHeld': new_held, 'onceSingle': once_single}, open(args.out, 'w'), ensure_ascii=False)
    tally = collections.Counter(p['source'] for p in picks)
    print(json.dumps({'items': len(items), 'neighbor': tally['neighbor'], 'singleSense': tally['single-sense'], 'rest': len(rest)}))


def cmd_add(args):
    if args.source not in LIBRARY_SOURCES:
        sys.exit(f'样本库只收 {sorted(LIBRARY_SOURCES)}')
    rows = [json.loads(line) for line in open(args.rows) if line.strip()]
    spans = [(r['sentenceText'], r['start'], r['end']) for r in rows]
    vectors = embed(spans)
    keep = [i for i in range(len(rows)) if vectors[i].any()]
    # f：小写表面形式（规划 12-20，按词形停用的放回计数用）；只对新写入的行记，旧行不回填。
    def surface(r):
        return (r.get('surface') or ''.join(list(r['sentenceText'])[r['start']:r['end']])).lower()
    meta = [{'e': rows[i]['entryId'], 's': rows[i]['senseId'], 'src': args.source, 'p': rows[i]['paperId'], 'f': surface(rows[i])}
            for i in keep]
    manifest = write_shard(args.library, vectors[keep], meta, f'{args.source} {os.path.basename(args.rows)}')
    print(json.dumps({'added': len(keep), 'total': manifest['count']}))


def cmd_build(args):
    moves = json.load(open(args.moves))['moves'] if args.moves else {}
    vectors = np.load(args.vectors)
    done = np.load(args.vectors.replace('.npy', '.done.npy')) if os.path.exists(args.vectors.replace('.npy', '.done.npy')) else None
    keep, meta = [], []
    for i, line in enumerate(open(args.data)):
        r = json.loads(line)
        if done is not None and not done[i]:
            continue
        sense = r['s']
        if sense in moves:
            continue  # 改挂过来的（legacy-moved）和作废的都不进样本库
        keep.append(i)
        meta.append({'e': r['e'], 's': sense, 'src': 'legacy', 'p': r['p']})
    q = np.clip(np.round(vectors[keep].astype(np.float32) * 127), -127, 127).astype(np.int8)
    manifest = write_shard(args.library, q, meta, 'legacy from git occurrences + 2026-12-07 export')
    print(json.dumps({'added': len(keep), 'total': manifest['count']}))


def main():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest='command', required=True)
    j = sub.add_parser('judge'); j.add_argument('--queue', required=True); j.add_argument('--library'); j.add_argument('--moves'); j.add_argument('--vectors'); j.add_argument('--out', required=True)
    a = sub.add_parser('add'); a.add_argument('--rows', required=True); a.add_argument('--library', required=True); a.add_argument('--source', required=True)
    b = sub.add_parser('build'); b.add_argument('--data', required=True); b.add_argument('--vectors', required=True)
    b.add_argument('--moves'); b.add_argument('--library', required=True)
    args = parser.parse_args()
    {'judge': cmd_judge, 'add': cmd_add, 'build': cmd_build}[args.command](args)


if __name__ == '__main__':
    main()
