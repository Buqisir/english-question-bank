"""
Pure-Acoustic Emotion / Whisper / Vocal-Fry Prosody Gate (v2, 2026-12-30).

Upgrades the prior wordlist-gated emotion scan after Owner QA recalled
`course-3050 4157-american suspect` (whispery film-noir acting) and full-corpus
recall exposed dramatic acting on non-emotional words (`OD6205 expo`, `OD5303 reef`,
`OD0180 decrease`, `OD4654 as good as`, `OD8746 keep a secret`, `OD8820 out of breath`,
`OD1886 speechless`, `OD0912 unpleasant`, `OD1036 get lost`).

NO wordlist is used. Triggers rely solely on Praat acoustic measurements against
the speaker baseline (US female Jessica ~195–210 Hz, UK male George ~125–145 Hz):
  1. Severe whisper (normal pitch possible!): `act_rms <= 0.038` OR (`pair_drms_db <= -6.0` and `act_rms <= 0.048`)
  2. Severe vocal fry / low-pitch creak: `f0_med <= 100.0` (US) AND `fry_frac >= 0.55` AND `act_rms <= 0.055`
  3. Moderate composite score for triage (`score >= 10.0` high-priority ear review)

Note on Praat pitch tracking:
  Use `pitch_floor=55` consistently when measuring fry/octave-dropped speech; higher floors
  (e.g. 75 Hz) can flip subharmonic vocal fry up by an octave (~95 Hz -> ~190 Hz), hiding creak.
"""
from __future__ import annotations


def acoustic_outlier_score(
    accent: str,
    f0_med: float,
    fry_frac: float,
    act_rms: float,
    rms_diff_pair_db: float | None = None,
    f0_range_st: float | None = None,
    low_hnr_frac: float | None = None,
) -> float:
    """Compute a wordlist-free acoustic acting/whisper/fry outlier score."""
    acc = accent.lower()
    is_us = acc.startswith('am') or acc.startswith('us')
    score = 0.0
    if is_us:
        if 0 < f0_med < 165.0:
            score += min(6.0, (165.0 - f0_med) / 14.0)
        if fry_frac > 0.30:
            score += min(5.0, (fry_frac - 0.30) * 10.0)
        if 0 < act_rms < 0.055:
            score += min(4.0, (0.055 - act_rms) / 0.008)
    else:
        if 0 < f0_med < 105.0:
            score += min(5.0, (105.0 - f0_med) / 6.0)
        if fry_frac > 0.40:
            score += min(4.5, (fry_frac - 0.40) * 10.0)
        if 0 < act_rms < 0.048:
            score += min(4.0, (0.048 - act_rms) / 0.008)
    if rms_diff_pair_db is not None and rms_diff_pair_db < -2.0:
        score += min(4.0, (-2.0 - rms_diff_pair_db) / 1.5)
    if f0_range_st is not None and f0_range_st > 14.0:
        score += min(2.0, (f0_range_st - 14.0) / 6.0)
    if low_hnr_frac is not None and low_hnr_frac > 0.60:
        score += min(2.0, (low_hnr_frac - 0.60) * 5.0)
    return round(score, 2)


def classify_acting_tier(
    accent: str,
    f0_med: float,
    fry_frac: float,
    act_rms: float,
    rms_diff_pair_db: float | None = None,
) -> str:
    """Return 'severe_whisper', 'severe_low_fry', 'triage_high', or 'ok'."""
    acc = accent.lower()
    is_us = acc.startswith('am') or acc.startswith('us')
    drms = rms_diff_pair_db if rms_diff_pair_db is not None else 0.0
    if (0 < act_rms <= 0.038) or (drms <= -6.0 and 0 < act_rms <= 0.048):
        return 'severe_whisper'
    if is_us and 0 < f0_med <= 100.0 and fry_frac >= 0.55 and 0 < act_rms <= 0.055:
        return 'severe_low_fry'
    if not is_us and 0 < f0_med <= 95.0 and fry_frac >= 0.55 and 0 < act_rms <= 0.050:
        return 'severe_low_fry'
    if acoustic_outlier_score(acc, f0_med, fry_frac, act_rms, rms_diff_pair_db) >= 10.0:
        return 'triage_high'
    return 'ok'


def _self_test() -> None:
    # Normal-pitch whisper (missed by pitch-only scoring!)
    assert classify_acting_tier('american', 180.5, 0.0, 0.0365, -6.80) == 'severe_whisper'
    assert classify_acting_tier('american', 193.0, 0.0, 0.0351, -6.97) == 'severe_whisper'
    # Severe dramatic vocal fry
    assert classify_acting_tier('american', 87.6, 0.603, 0.0412, -2.93) == 'severe_low_fry'
    assert classify_acting_tier('american', 89.8, 0.560, 0.0427, -6.60) == 'severe_whisper'
    # Owner example suspect (score >= 10.0 using pre-patch pitch=127, or whisper drop)
    assert acoustic_outlier_score('american', 127.0, 0.579, 0.0378, -4.23, 11.2, 0.797) >= 10.0
    # Clean neutral dictionary reading
    assert classify_acting_tier('american', 198.0, 0.10, 0.085, 0.2) == 'ok'
    assert classify_acting_tier('british', 132.0, 0.15, 0.095, 0.5) == 'ok'
    # UK weak sigh
    assert classify_acting_tier('british', 112.4, 0.143, 0.0333, -7.35) == 'severe_whisper'
    print('emotion_prosody_gate_v2 self-test: PASS')


if __name__ == '__main__':
    _self_test()
