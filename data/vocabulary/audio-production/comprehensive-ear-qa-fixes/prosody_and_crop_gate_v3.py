#!/usr/bin/env python3
"""Reusable Multi-Angle Prosody, Intonation & Crop-Boundary Gate (v3) for ElevenLabs eleven_v4 Dictionary Audio.

Consolidates all waveform-level failure mechanisms discovered during full-corpus (26,486-clip) native ear QA:
  1. Breathy whisper & vocal-fry acting (paired dRMS + single-clip absolute RMS / F0 / fry-fraction / HNR)
  2. Terminal rising question intonation ("uptalk" on declarative words & phrases, e.g. "Fair game?")
  3. Carrier coarticulation bleed & crop boundary damage (onset step-edge / clipped initial fricative, tail chop)
  4. Onomatopoeia / theatrical sound-effect acting (shriek F0 > 370 Hz, flat synthetic beep F0 IQR < 3.5 Hz, unvoiced sigh)

Usage:
  python3 prosody_and_crop_gate_v3.py --self-test
  python3 prosody_and_crop_gate_v3.py --audio-dir path/to/audio --accent american
"""

from __future__ import annotations

import argparse
import json
import math
import subprocess
import sys
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

import numpy as np
import parselmouth


@dataclass
class ClipAcousticMetrics:
    file: str
    accent: str
    duration_s: float
    active_rms: float
    first_20ms_rms: float
    last_30ms_rms: float
    onset_ratio: float
    tail_ratio: float
    f0_median_hz: float
    f0_p05_hz: float
    f0_p95_hz: float
    f0_iqr_hz: float
    fry_fraction: float
    voiced_fraction: float
    hnr_mean_db: float
    terminal_rise_st: float
    peak_tail_st: float
    flags: List[str] = field(default_factory=list)


def decode_pcm_f32(mp3_path: Path, sr: int = 44100) -> np.ndarray:
    proc = subprocess.Popen(
        [
            "ffmpeg", "-v", "error", "-i", str(mp3_path),
            "-ar", str(sr), "-ac", "1", "-f", "f32le", "pipe:1",
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    out, err = proc.communicate()
    if proc.returncode != 0 or not out:
        raise RuntimeError(f"ffmpeg decode failed for {mp3_path}: {err.decode('utf-8', 'ignore')}")
    return np.frombuffer(out, dtype=np.float32).copy()


def analyze_pcm(
    pcm: np.ndarray,
    accent: str = "american",
    sr: int = 44100,
    file_label: str = "<memory>",
    is_phrase: bool = False,
    pair_uk_rms: Optional[float] = None,
) -> ClipAcousticMetrics:
    dur = float(len(pcm)) / float(sr)
    n20 = max(1, int(0.020 * sr))
    n30 = max(1, int(0.030 * sr))
    f20 = float(np.sqrt(np.mean(pcm[: min(len(pcm), n20)] ** 2))) if len(pcm) else 0.0
    l30 = float(np.sqrt(np.mean(pcm[max(0, len(pcm) - n30) :] ** 2))) if len(pcm) else 0.0

    # Downsample 3x (14.7 kHz) for fast, accurate Praat F0 & HNR analysis down to 55 Hz vocal fry
    y = pcm[::3].astype(np.float64)
    sr_p = sr // 3
    hop = max(1, int(0.010 * sr_p))
    nf = len(y) // hop
    if nf > 0:
        frames = np.sqrt(np.mean(y[: nf * hop].reshape(nf, hop) ** 2, axis=1))
        pk = float(frames.max())
        act = frames[frames > max(0.005, pk * 0.08)]
        active_rms = float(np.sqrt(np.mean(act ** 2))) if len(act) else 0.0
    else:
        active_rms = 0.0

    onset_ratio = (f20 / active_rms) if active_rms > 1e-5 else 0.0
    tail_ratio = (l30 / active_rms) if active_rms > 1e-5 else 0.0

    snd = parselmouth.Sound(y, sampling_frequency=sr_p)
    ceiling = 430.0 if accent == "american" else 300.0
    pitch = snd.to_pitch(time_step=0.01, pitch_floor=55.0, pitch_ceiling=ceiling)
    freqs = pitch.selected_array["frequency"]
    voiced_idx = np.where(freqs > 0)[0]
    voiced_frac = float(len(voiced_idx)) / float(max(1, len(freqs)))

    if len(voiced_idx) > 0:
        vv = freqs[voiced_idx]
        f0_med = float(np.median(vv))
        f0_p05 = float(np.percentile(vv, 5))
        f0_p95 = float(np.percentile(vv, 95))
        f0_iqr = float(np.percentile(vv, 75) - np.percentile(vv, 25))
        fry_frac = float(np.mean((vv >= 55.0) & (vv <= 125.0)))
        if len(vv) >= 12:
            n = len(vv)
            head_med = float(np.median(vv[: max(3, n // 2)]))
            tail_med = float(np.median(vv[(2 * n) // 3 :]))
            tail_p90 = float(np.percentile(vv[(2 * n) // 3 :], 90))
            # Check final 3 voiced frames vs tail peak to distinguish sustained question rise from normal nuclear fall
            end_med = float(np.median(vv[-min(4, len(vv)) :]))
            rise_st = 12.0 * math.log2(max(tail_med, 1.0) / max(head_med, 1.0))
            end_vs_head_st = 12.0 * math.log2(max(end_med, 1.0) / max(head_med, 1.0))
            peak_tail_st = 12.0 * math.log2(max(tail_p90, 1.0) / max(head_med, 1.0))
            if end_vs_head_st < 1.0:
                # Pitch rose onto nuclear stressed syllable and then fell cleanly -> not terminal uptalk
                rise_st = min(rise_st, end_vs_head_st)
        else:
            rise_st = 0.0
            peak_tail_st = 0.0
    else:
        f0_med = f0_p05 = f0_p95 = f0_iqr = fry_frac = rise_st = peak_tail_st = 0.0

    harm = snd.to_harmonicity_cc(time_step=0.01, minimum_pitch=60.0, silence_threshold=0.1, periods_per_window=1.0)
    hv = harm.values[0]
    hv_valid = hv[hv > -100.0]
    hnr_db = float(np.mean(hv_valid)) if len(hv_valid) else 0.0

    flags: List[str] = []

    # Gate 1: Breathy whisper & vocal-fry acting
    if accent == "american":
        if 0 < f0_med < 142.0 or fry_frac > 0.45:
            flags.append(f"vocal_fry_acting(f0={f0_med:.0f}Hz,fry={fry_frac:.2f})")
        if active_rms < 0.042:
            flags.append(f"whisper_low_rms(rms={active_rms:.4f})")
        if pair_uk_rms and pair_uk_rms > 0 and active_rms > 0:
            drms_db = 20.0 * math.log10(active_rms / pair_uk_rms)
            if drms_db <= -4.5 and (active_rms < 0.052 or hnr_db < 10.5):
                flags.append(f"paired_whisper_drop(dRMS={drms_db:+.1f}dB)")
    else:
        if active_rms < 0.040:
            flags.append(f"uk_whisper_low_rms(rms={active_rms:.4f})")

    # Gate 2: Terminal rising question intonation ("Fair game?")
    rise_thresh = 3.2 if is_phrase else 4.2
    if len(voiced_idx) >= 14 and rise_st >= rise_thresh and peak_tail_st >= 4.8:
        flags.append(f"question_rising_intonation(rise={rise_st:+.1f}st,tail_pk={peak_tail_st:+.1f}st)")

    # Gate 3: Crop boundary truncation & carrier onset bleed
    if dur < 0.25:
        flags.append(f"too_short({dur:.3f}s)")
    if onset_ratio > 0.55 and f20 > 0.030:
        flags.append(f"abrupt_onset_or_carrier_bleed(f20={f20:.3f},ratio={onset_ratio:.2f})")
    if tail_ratio > 0.48 and l30 > 0.025:
        flags.append(f"abrupt_tail_truncation(l30={l30:.3f},ratio={tail_ratio:.2f})")

    # Gate 4: Onomatopoeia / theatrical shriek / synthetic beep / unvoiced sigh
    max_normal_p95 = 375.0 if accent == "american" else 270.0
    if f0_p95 > max_normal_p95:
        flags.append(f"theatrical_high_pitch(p95={f0_p95:.0f}Hz)")
    if len(voiced_idx) >= 18 and 0 < f0_iqr < 3.0 and f0_med > 240.0:
        flags.append(f"synthetic_flat_beep(f0={f0_med:.0f}Hz,iqr={f0_iqr:.1f}Hz)")
    if dur >= 0.45 and voiced_frac < 0.14:
        flags.append(f"unvoiced_exhalation_or_sfx(voiced={voiced_frac:.2f})")

    return ClipAcousticMetrics(
        file=file_label,
        accent=accent,
        duration_s=round(dur, 3),
        active_rms=round(active_rms, 4),
        first_20ms_rms=round(f20, 4),
        last_30ms_rms=round(l30, 4),
        onset_ratio=round(onset_ratio, 3),
        tail_ratio=round(tail_ratio, 3),
        f0_median_hz=round(f0_med, 1),
        f0_p05_hz=round(f0_p05, 1),
        f0_p95_hz=round(f0_p95, 1),
        f0_iqr_hz=round(f0_iqr, 1),
        fry_fraction=round(fry_frac, 3),
        voiced_fraction=round(voiced_frac, 3),
        hnr_mean_db=round(hnr_db, 2),
        terminal_rise_st=round(rise_st, 2),
        peak_tail_st=round(peak_tail_st, 2),
        flags=flags,
    )


def run_self_test() -> int:
    sr = 44100
    t = np.linspace(0.0, 0.80, int(0.80 * sr), endpoint=False)
    env = np.ones_like(t)
    fade = int(0.05 * sr)
    env[:fade] = np.linspace(0.0, 1.0, fade)
    env[-fade:] = np.linspace(1.0, 0.0, fade)

    # 1. Clean declarative falling US voice (~210 -> 170 Hz, RMS ~ 0.08)
    f_clean = np.linspace(215.0, 170.0, len(t))
    phase_clean = 2.0 * np.pi * np.cumsum(f_clean) / sr
    pcm_clean = (0.11 * env * (0.7 * np.sin(phase_clean) + 0.3 * np.sin(2 * phase_clean))).astype(np.float32)
    pad = np.zeros(int(0.06 * sr), dtype=np.float32)
    m_clean = analyze_pcm(np.concatenate([pad, pcm_clean, pad]), accent="american", sr=sr, file_label="clean_decl")
    assert not m_clean.flags, f"Clean synthetic clip unexpectedly flagged: {m_clean.flags}"

    # 2. Terminal rising question intonation (~185 -> 285 Hz)
    f_rise = np.linspace(185.0, 295.0, len(t))
    phase_rise = 2.0 * np.pi * np.cumsum(f_rise) / sr
    pcm_rise = (0.11 * env * np.sin(phase_rise)).astype(np.float32)
    m_rise = analyze_pcm(np.concatenate([pad, pcm_rise, pad]), accent="american", sr=sr, file_label="rising_q", is_phrase=True)
    assert any("question_rising_intonation" in fl for fl in m_rise.flags), f"Failed to flag rising pitch: {m_rise}"

    # 3. Low vocal-fry whisper (~92 Hz, low RMS 0.025)
    f_fry = np.linspace(96.0, 86.0, len(t))
    phase_fry = 2.0 * np.pi * np.cumsum(f_fry) / sr
    pcm_fry = (0.032 * env * np.sin(phase_fry)).astype(np.float32)
    m_fry = analyze_pcm(np.concatenate([pad, pcm_fry, pad]), accent="american", sr=sr, file_label="fry_whisper")
    assert any("vocal_fry_acting" in fl for fl in m_fry.flags) and any("whisper_low_rms" in fl for fl in m_fry.flags), f"Failed to flag fry/whisper: {m_fry}"

    # 4. Abrupt onset + tail truncation (no silence lead-in/out)
    pcm_chop = (0.12 * np.sin(phase_clean)).astype(np.float32)
    m_chop = analyze_pcm(pcm_chop, accent="american", sr=sr, file_label="chopped_clip")
    assert any("abrupt_onset" in fl for fl in m_chop.flags) and any("abrupt_tail" in fl for fl in m_chop.flags), f"Failed to flag crop truncation: {m_chop}"

    # 5. Synthetic flat beep (335 Hz flat sine)
    pcm_beep = (0.11 * env * np.sin(2.0 * np.pi * 335.0 * t)).astype(np.float32)
    m_beep = analyze_pcm(np.concatenate([pad, pcm_beep, pad]), accent="american", sr=sr, file_label="flat_beep")
    assert any("synthetic_flat_beep" in fl for fl in m_beep.flags), f"Failed to flag flat beep: {m_beep}"

    print("SELF-TEST PASS: all 5 synthetic prosody & crop-boundary test cases verified.", flush=True)
    return 0


def main(argv: Optional[Sequence[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--self-test", action="store_true", help="Run built-in synthetic unit checks and exit.")
    ap.add_argument("--audio-dir", type=Path, help="Directory of .mp3 clips to scan.")
    ap.add_argument("--accent", choices=("american", "british", "auto"), default="auto")
    ap.add_argument("--json-out", type=Path, help="Optional JSON report path.")
    args = ap.parse_args(argv)

    if args.self_test:
        return run_self_test()
    if not args.audio_dir or not args.audio_dir.is_dir():
        ap.error("--audio-dir is required unless --self-test is passed.")

    mp3s = sorted(args.audio_dir.glob("*.mp3"))
    results = []
    flagged = 0
    for p in mp3s:
        acc = args.accent
        if acc == "auto":
            acc = "british" if ("_br" in p.stem or "-br" in p.stem) else "american"
        pcm = decode_pcm_f32(p)
        m = analyze_pcm(pcm, accent=acc, file_label=p.name)
        results.append(asdict(m))
        if m.flags:
            flagged += 1
            print(f"[FLAG] {p.name}: {', '.join(m.flags)}")
    print(f"Scanned {len(results)} clips; flagged {flagged}.")
    if args.json_out:
        args.json_out.write_text(json.dumps(results, indent=2, ensure_ascii=False), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
