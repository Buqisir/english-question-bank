"""Label connected speech (连读/弱读等) in one paper's listening recording.

    python label.py --analysis <listening analysis json> --audio <playback.mp3> --out <file>
                    [--paper-id <id>] [--previous <file>]

Input: listening-analysis-v1 shaped JSON (materials[].sentences[] with id, en, passes) and
the paper's playback.mp3; times in passes are seconds in that file. Only the first pass of
each sentence is analysed. Output: listening-connected-speech-v1 (see
shared/listening-connected-speech/format.mjs). A previous output with the same rule and
model versions is reused per segment whose sentences are unchanged.

Models are the pinned Hugging Face snapshots in setup.sh (offline after setup).
"""
import argparse
import datetime
import hashlib
import json
import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import rules  # noqa: E402

SCHEMA = 'listening-connected-speech-v1'
MODELS = {
    'primary': ('ginic/full_dataset_train_3_wav2vec2-large-xlsr-53-buckeye-ipa', 'fe8b6d1a1433e65a57e2fff408a25738088aa5f1'),
    'koel': ('KoelLabs/xlsr-english-01', '67d248e15989203d3538ae04e8d2cf44f5b3edad'),
    'lv60': ('facebook/wav2vec2-lv-60-espeak-cv-ft', 'ae45363bf3413b374fecd9dc8bc1df0e24c3b7f4'),
}
# Cut variants of the primary model: (start shift, end shift, tempo).
CUTS = {'base': (0, 0, 1.0), 'wide': (-0.1, 0.1, 1.0), 'narrow': (0.08, -0.05, 1.0), 'slow': (0, 0, 0.9), 'fast': (0, 0, 1.1)}
RATE = 16000


def model_version():
    return hashlib.sha256(json.dumps([MODELS, CUTS], sort_keys=True).encode()).hexdigest()[:12]


def label_version():
    return f'{rules.RULE_VERSION}+{model_version()}'


def decode(audio, start, end, tempo=1.0):
    import numpy as np
    cmd = ['ffmpeg', '-v', 'quiet', '-ss', f'{max(0.0, start):.3f}', '-to', f'{end:.3f}', '-i', audio, '-ac', '1', '-ar', str(RATE)]
    if tempo != 1.0:
        cmd += ['-af', f'atempo={tempo}']
    raw = subprocess.run(cmd + ['-f', 'f32le', '-'], capture_output=True, check=True).stdout
    return np.frombuffer(raw, dtype=np.float32)


class Recognizer:
    def __init__(self, name, threads):
        import torch
        from huggingface_hub import snapshot_download
        from transformers import AutoModelForCTC, AutoProcessor
        torch.set_num_threads(threads)
        repo, revision = MODELS[name]
        local = snapshot_download(repo, revision=revision, allow_patterns=['*.json', '*.safetensors', '*.bin', '*.txt'],
                                  local_files_only=os.environ.get('HF_HUB_OFFLINE') == '1')
        self.torch = torch
        self.processor = AutoProcessor.from_pretrained(local)
        self.model = AutoModelForCTC.from_pretrained(local).eval()
        tok = self.processor.tokenizer
        self.tokenizer = tok
        self.skip = {tok.pad_token_id, tok.bos_token_id, tok.eos_token_id, tok.unk_token_id}
        self.ratio = getattr(self.model.config, 'inputs_to_logits_ratio', 320)

    def __call__(self, samples, offset=0.0, tempo=1.0):
        """CTC greedy decode -> [[phone, start, end], ...] in seconds of the original recording."""
        if len(samples) < RATE // 10:
            return []
        values = self.processor(samples, sampling_rate=RATE, return_tensors='pt').input_values
        with self.torch.no_grad():
            ids = self.model(values).logits.argmax(-1)[0].tolist()
        out, prev = [], None
        for frame, i in enumerate(ids):
            if i != prev and i not in self.skip:
                token = self.tokenizer.convert_ids_to_tokens(i)
                if token not in ('|', ' '):
                    out.append([token, frame, frame])
            elif i == prev and out and i not in self.skip:
                out[-1][2] = frame
            prev = i
        step = self.ratio / RATE * tempo
        return [[t, round(offset + a * step, 3), round(offset + (b + 1) * step, 3)] for t, a, b in out]


def sentences_of(analysis):
    def order(segment_id):
        tail = segment_id.rsplit('-', 1)[-1]
        return (0, int(tail)) if tail.isdigit() else (1, segment_id)
    for segment_id in sorted(analysis.get('materials', {}), key=order):
        material = analysis['materials'][segment_id]
        for sentence in material.get('sentences') or []:
            passes = sentence.get('passes') or []
            if sentence.get('id') and sentence.get('en') and passes and passes[0]['end'] > passes[0]['start']:
                yield segment_id, sentence


def binding(sentence):
    p = sentence['passes'][0]
    return {'textSha256': rules.text_sha(sentence['en']), 'start': p['start'], 'end': p['end']}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--analysis', required=True)
    parser.add_argument('--audio', required=True)
    parser.add_argument('--out', required=True)
    parser.add_argument('--paper-id')
    parser.add_argument('--previous')
    parser.add_argument('--heard-cache', help='raw recogniser output per sentence; lets a rule change re-score without the models')
    parser.add_argument('--threads', type=int, default=os.cpu_count() or 4)
    args = parser.parse_args()
    started = time.time()
    analysis = json.load(open(args.analysis, encoding='utf-8'))
    paper_id = args.paper_id or analysis.get('paperId')
    audio_sha = hashlib.sha256(open(args.audio, 'rb').read()).hexdigest()
    version = label_version()
    by_segment = {}
    for segment_id, sentence in sentences_of(analysis):
        by_segment.setdefault(segment_id, []).append(sentence)
    previous = None
    if args.previous and os.path.exists(args.previous):
        previous = json.load(open(args.previous, encoding='utf-8'))
        if previous.get('labelVersion') != version or previous.get('paperId') != paper_id or previous.get('audioSha256') != audio_sha:
            previous = None

    def reusable(segment_id, sentences):
        old = previous and previous['segments'].get(segment_id)
        return bool(old) and [s['id'] for s in sentences] == old['sentenceIds'] \
            and all(previous['sentences'].get(s['id'], {}).get('binding') == binding(s) for s in sentences)

    todo = {seg: ss for seg, ss in by_segment.items() if not reusable(seg, ss)}
    cache = {}
    if args.heard_cache and os.path.exists(args.heard_cache):
        cache = json.load(open(args.heard_cache, encoding='utf-8'))
        if cache.get('modelVersion') != model_version() or cache.get('audioSha256') != audio_sha:
            cache = {}
    cached = cache.get('sentences', {})
    heard = {}
    missing = []
    for sentences in todo.values():
        for sentence in sentences:
            entry = cached.get(sentence['id'])
            if entry and entry.get('binding') == binding(sentence):
                heard[sentence['id']] = entry['heard']
            else:
                missing.append(sentence)
    if missing:
        fresh = {}
        for name in ('primary', 'koel', 'lv60'):
            recognizer = Recognizer(name, args.threads)
            for sentence in missing:
                p = sentence['passes'][0]
                entry = fresh.setdefault(sentence['id'], {'primary': {}})
                if name == 'primary':
                    for cut, (ds, de, tempo) in CUTS.items():
                        start, end = p['start'] + ds, p['end'] + de
                        if end - start < 0.1:  # too short to shift: use the plain cut
                            start, end = p['start'], p['end']
                        entry['primary'][cut] = recognizer(decode(args.audio, start, end, tempo), max(0.0, start), tempo)
                else:
                    entry[name] = recognizer(decode(args.audio, p['start'], p['end']), p['start'])
            del recognizer
        heard.update(fresh)
        if args.heard_cache:
            keep = {s['id']: {'binding': binding(s), 'heard': heard[s['id']]} for ss in by_segment.values() for s in ss if s['id'] in heard}
            keep = {**{k: v for k, v in cached.items() if k not in keep}, **keep}
            tmp = args.heard_cache + '.partial'
            with open(tmp, 'w', encoding='utf-8') as fh:
                json.dump({'modelVersion': model_version(), 'audioSha256': audio_sha, 'sentences': keep}, fh, ensure_ascii=False, separators=(',', ':'))
            os.replace(tmp, args.heard_cache)
    canon = rules.Espeak()
    out = {'schemaVersion': SCHEMA, 'paperId': paper_id, 'audioSha256': audio_sha, 'labelVersion': version,
           'ruleVersion': rules.RULE_VERSION, 'models': {k: {'id': m, 'revision': r} for k, (m, r) in MODELS.items()},
           'generatedAt': datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds'),
           'segments': {}, 'sentences': {}, 'counts': {}}
    # Accent per segment; a short segment with too few post-vocalic r takes the whole paper's.
    coda = {}
    for segment_id, sentences in todo.items():
        kept = total = 0
        for s in sentences:
            a, b = rules.coda_r(rules.words(s['en']), heard[s['id']]['primary']['base'], canon)
            kept += a
            total += b
        coda[segment_id] = (kept, total)
    for segment_id in by_segment:
        if segment_id not in todo:
            coda[segment_id] = tuple(previous['segments'][segment_id]['codaR'])
    paper_coda = [sum(k for k, _ in coda.values()), sum(t for _, t in coda.values())]
    reused = 0
    for segment_id, sentences in by_segment.items():
        if segment_id not in todo:
            out['segments'][segment_id] = previous['segments'][segment_id]
            for s in sentences:
                out['sentences'][s['id']] = previous['sentences'][s['id']]
            reused += 1
            continue
        kept, total = coda[segment_id]
        label, basis = rules.accent(kept, total), 'segment'
        if label == 'unknown':
            label, basis = rules.accent(*paper_coda), 'paper'
        counts = {}
        for s in sentences:
            marks, c = rules.score_sentence(s['en'], heard[s['id']], canon, label)
            out['sentences'][s['id']] = {'segmentId': segment_id, 'binding': binding(s), 'marks': marks}
            for (kind, tier), n in c.items():
                counts.setdefault(kind, {'A': 0, 'B': 0})[tier] += n
        out['segments'][segment_id] = {'accent': label, 'accentBasis': basis, 'codaR': [kept, total],
                                       'sentenceIds': [s['id'] for s in sentences], 'counts': counts}
    for segment in out['segments'].values():
        for kind, c in segment['counts'].items():
            total_counts = out['counts'].setdefault(kind, {'A': 0, 'B': 0})
            total_counts['A'] += c['A']
            total_counts['B'] += c['B']
    tmp = args.out + '.partial'
    with open(tmp, 'w', encoding='utf-8') as fh:
        json.dump(out, fh, ensure_ascii=False, separators=(',', ':'))
    os.replace(tmp, args.out)
    marks = sum(len(s['marks']) for s in out['sentences'].values())
    print(json.dumps({'paperId': paper_id, 'labelVersion': version, 'segments': len(out['segments']), 'reusedSegments': reused,
                      'sentences': len(out['sentences']), 'marks': marks,
                      'accents': {k: v['accent'] for k, v in out['segments'].items()}, 'seconds': round(time.time() - started, 1)}, ensure_ascii=False))


if __name__ == '__main__':
    main()
