"""
Reusable Emotion / Whisper / Sigh / Vocal-Fry Prosody Gate (v1, 2026-12-30).
Created after Owner QA recalled `OD0799-american regretful` (/rɪˈɡretfəl/), which passed
Whisper, wav2vec2 (PER=0.000), and the 2-syllable-only stress gate while exhibiting:
  - Jessica pitch collapse into vocal fry (f0_med=125.7 Hz vs neutral p50=186.5 Hz, fry_frac=0.50)
  - -6.32 dB active RMS drop relative to UK George (bottom 0.6%)
  - +2.96 st excess pitch std vs UK pair (p94.1)
  - 3-syllable stress inversion (S1 re- +1.9 st above stressed S2 -gret-, -ful dragged 1.92x)

Empirically calibrated on 26,486 Otter/course-3050 clips (32/32 ear-verified true positives
at US score >= 9.0 / UK score >= 5.5).
"""
from __future__ import annotations
import csv, re, subprocess
from pathlib import Path
import numpy as np, parselmouth

EMO_PAT = re.compile(
    r'\b('
    r'regret\w*|sad\w*|sorr\w*|depress\w*|anxi\w*|afraid|fear\w*|scar(e|ed|y|ing)|terrif\w*|horrif\w*|horror\w*|'
    r'exhaust\w*|tired\w*|weary|sleepy|drowsy|bored\w*|boring|lonely|loneliness|guilt\w*|sham(e|ed|eful|eless)|asham\w*|'
    r'apolog\w*|grief|griev\w*|mourn\w*|hopeless\w*|helpless\w*|despair\w*|desperat\w*|miserabl\w*|pathetic\w*|tragic\w*|'
    r'angry|anger\w*|furious\w*|rage|irritat\w*|annoy\w*|frustrat\w*|embarrass\w*|nervous\w*|panic\w*|worr(y|ied|ying|ies)|'
    r'dread\w*|jealous\w*|envious|envy|proud\w*|grateful\w*|thankful\w*|sympath\w*|pity|pitiful|forgiv\w*|mercy|merciful|'
    r'disappoint\w*|heartbr\w*|devastat\w*|distress\w*|agon\w*|suffer\w*|painful\w*|hurt\w*|bitter\w*|harsh\w*|cruel\w*|'
    r'awful|terrible|horrible|dreadful|disgust\w*|repuls\w*|gross|unhappy|unfortunat\w*|unpleasant\w*|uncomfort\w*|'
    r'reliev\w*|relief|comfort\w*|sooth\w*|gentle\w*|gently|tender\w*|sweet\w*|lov(e|ed|ely|ing)|hat(e|ed|eful)|ador\w*|'
    r'excit\w*|thrill\w*|delight\w*|joy\w*|cheerful\w*|happy|happiness|glad\w*|ecstat\w*|amaz\w*|astonish\w*|shock\w*|surpris\w*|'
    r'wonderful|fantastic|marvel\w*|awesom\w*|brilliant|stunning|gorgeous|fabulous|incredibl\w*|magnificent|'
    r'sigh\w*|cry|cried|crying|weep\w*|sob\w*|scream\w*|shriek\w*|shout\w*|yell\w*|roar\w*|growl\w*|groan\w*|moan\w*|'
    r'gasp\w*|yawn\w*|giggle\w*|chuckle\w*|laugh\w*|whisper\w*|murmur\w*|mutter\w*|stutter\w*|trembl\w*|shiver\w*|shudder\w*|'
    r'cough\w*|sneeze\w*|creep\w*|breathless|breathy|teary|aching|shaky|loser|pointless|dishearten\w*|'
    r'ugh|uh|um|oh|ah|wow|yay|ouch|phew|alas|oops|hurrah|hooray|boo|bravo|damn|gosh|gee|shh|tsk|hmm|huh|aha|'
    r'speechless|restless|uneasy|tense|stressed|stressful|overwhelm\w*|insecure|awkward\w*|shy|timid|gloomy|glum|dismal|'
    r'sickness|ghostly|wasteful|weakly|emptiness|reluctant\w*|heartbreak\w*'
    r')\b', re.I
)

def measure_prosody(mp3_path: Path, accent: str) -> dict | None:
    raw = subprocess.run(
        ['ffmpeg', '-v', 'error', '-i', str(mp3_path), '-f', 'f32le', '-acodec', 'pcm_f32le', '-ar', '16000', '-ac', '1', '-'],
        stdout=subprocess.PIPE, check=True
    ).stdout
    a = np.frombuffer(raw, dtype=np.float32)
    if len(a) < 1600:
        return None
    dur = len(a) / 16000.0
    snd = parselmouth.Sound(a.astype(np.float64), sampling_frequency=16000.0)
    pitch = snd.to_pitch(time_step=0.01)
    inten = snd.to_intensity(time_step=0.01)
    ts = np.arange(0.0, dur, 0.01)
    ivs = np.nan_to_num(np.array([inten.get_value(float(t)) for t in ts]), nan=0.0)
    fvs = np.nan_to_num(np.array([pitch.get_value_at_time(float(t)) for t in ts]), nan=0.0)
    pk = float(ivs.max())
    act = np.where(ivs > max(40.0, pk - 25.0))[0]
    if len(act) < 4:
        return None
    a0, a1 = int(act[0]), int(act[-1])
    act_dur = (a1 - a0 + 1) * 0.01
    act_pcm = a[int(a0*160):min(len(a), int((a1+1)*160))]
    act_rms = float(np.sqrt(np.mean(act_pcm**2)))
    act_mask = (ivs > pk - 22.0) & (np.arange(len(ts)) >= a0) & (np.arange(len(ts)) <= a1)
    vf = fvs[act_mask & (fvs > 60.0)]
    if len(vf) >= 4:
        m0 = float(np.median(vf))
        vf = vf[~((vf > m0 * 1.95) & (vf > 330.0))]
    f0_med = float(np.median(vf)) if len(vf) >= 3 else 0.0
    f0_std_st = float(np.std(12 * np.log2(vf / max(1.0, f0_med)))) if len(vf) >= 3 else 0.0
    f0_range_st = float(12 * np.log2(np.percentile(vf, 95) / max(1.0, np.percentile(vf, 5)))) if len(vf) >= 3 else 0.0
    fry_thr = 130.0 if accent == 'american' else 84.0
    fry_frac = float(np.mean(vf < fry_thr)) if len(vf) >= 3 else 0.0
    return {
        'dur': round(dur, 3), 'act_dur': round(act_dur, 3), 'act_rms': round(act_rms, 4),
        'f0_med': round(f0_med, 1), 'f0_std_st': round(f0_std_st, 2),
        'f0_range_st': round(f0_range_st, 2), 'fry_frac': round(fry_frac, 3),
    }

def score_emotion(m: dict, pair_m: dict | None, accent: str, text: str) -> float:
    is_emo = 1 if EMO_PAT.search(text) else 0
    rms_diff = float(20 * np.log10(max(1e-5, m['act_rms']) / pair_m['act_rms'])) if (pair_m and pair_m['act_rms'] > 0) else 0.0
    dur_ratio = (m['act_dur'] / pair_m['act_dur']) if (pair_m and pair_m['act_dur'] > 0) else 1.0
    std_diff = (m['f0_std_st'] - pair_m['f0_std_st']) if pair_m else 0.0
    s = 0.0
    if accent == 'american':
        if 0 < m['f0_med'] < 155: s += min(4.0, (160 - m['f0_med']) / 10.0)
        if m['fry_frac'] >= 0.32: s += min(3.0, (m['fry_frac'] - 0.30) * 10.0)
        if rms_diff <= -4.0: s += min(3.5, (-rms_diff - 3.5) * 1.1)
        if m['act_rms'] < 0.048: s += min(2.5, (0.050 - m['act_rms']) * 150.0)
        if dur_ratio >= 1.18: s += min(2.5, (dur_ratio - 1.15) * 10.0)
        if std_diff >= 2.5: s += min(2.0, (std_diff - 2.0) * 0.9)
        if is_emo: s += 1.5
    else:
        if 0 < m['f0_med'] < 95: s += min(4.0, (98 - m['f0_med']) / 4.0)
        if m['act_rms'] < 0.062: s += min(3.5, (0.065 - m['act_rms']) * 150.0)
        if dur_ratio >= 1.15: s += min(2.5, (dur_ratio - 1.10) * 10.0)
        if m['f0_range_st'] >= 16.5: s += min(2.0, (m['f0_range_st'] - 16.0) * 0.7)
        if is_emo: s += 2.0
    return round(s, 2)

def should_flag(score: float, accent: str, is_emo: bool) -> bool:
    if accent == 'american':
        return score >= 9.0 or (is_emo and score >= 6.5)
    return score >= 5.0 or (is_emo and score >= 4.0)
