"""
Reusable NURSE (/ɜː/ / /ɜːr/) & Multilingual Rhoticity/Foreign-Leak Gate (2026-12-30).

Prompted by Owner QA recalling:
  - `course-3050 4292-british interpret` (/ɪnˈtɜːprɪt/ misread as /ɪntɛrprɪt/ with continental /ɛr/ + tapped r)
  - `course-3050 4095-american dessert` (/dɪˈzɜːrt/ misread as /dɪzɔːɹt/ "Dezort")
  - `batch-4 OD4821-british entrepreneur` (/ˌɒntrəprəˈnɜː/ read as French ɑ̃tʁəpʁənœʁ)
  - `batch-3 OD3142-br gourmet`, `OD3182-am ensemble`, `OD2577-br renaissance`, `OD4104-br mozzarella`
  - `batch-3 OD2377-br reread`, `course-3050 4420-br drama`, `batch-4 OD4448-br podcast` (prodcast)
  - `batch-3 OD3873 siheyuan`, `batch-4 OD6402 qipao` (Mandarin tone leaks)

Requires pairing wav2vec2 phoneme output with an independent word-level ASR (e.g. faster-whisper)
and ALWAYS ear-verifying candidates before rejection, because wav2vec2-lv-60-espeak-cv-ft has
systematic RP biases: RP /ɜː/ -> /ɑː/, /a/, /œ/, and short English words -> Mandarin tone digit 5.
"""
from __future__ import annotations

import re

NURSE_IPA_RE = re.compile(r'ɜː?')
W2V_NURSE_RE = re.compile(r'[ɜɚɝ]')
FOREIGN_NON_TONE_RE = re.compile(r'[ʁ̃ɲçɣχq]')
TONE_DIGIT_RE = re.compile(r'[1-5]')
ASCII_TRILL_R_RE = re.compile(r'(?<![a-z])r|r(?![a-z])|(?<=[aeiouəɪɛæɑɒɔʌʊu])r(?=[aeiouəɪɛæɑɒɔʌʊu])')


def classify_nurse_hit(ipa: str, w2v_hyp: str, accent: str) -> str | None:
    """Return subtype string if a NURSE-vowel word lacks /ɜɚɝ/ in w2v_hyp, else None."""
    if not NURSE_IPA_RE.search(ipa or ''):
        return None
    h = (w2v_hyp or '').replace(' ', '')
    if not h:
        return None
    if W2V_NURSE_RE.search(h):
        return None
    if any(ch in h for ch in ('ɛr', 'er', 'ɛɹ', 'eɹ')):
        return 'er_ɛr_interpret_class'
    if any(ch in h for ch in ('œ', 'ø')):
        return 'front_rounded_œ_ø'
    if any(ch in h for ch in ('ɔː', 'ɔ', 'oʊ', 'oː', 'o')):
        return 'back_round_o_ɔ'
    if any(ch in h for ch in ('ɑː', 'ɑ', 'aː', 'a', 'æ', 'ɐ')):
        return 'open_ɑ_a_æ'
    if any(ch in h for ch in ('ɛ', 'e')):
        return 'front_mid_ɛ_e'
    if any(ch in h for ch in ('ʌ', 'ə')):
        return 'central_ʌ_ə'
    return 'other'


def detect_multilingual_leak(word: str, ipa: str, w2v_hyp: str, accent: str) -> list[str]:
    """Emit flags for non-English phonemes, Mandarin tone digits on multi-syllable/loan words, or literal ASCII r."""
    h = (w2v_hyp or '').replace(' ', '')
    flags: list[str] = []
    if FOREIGN_NON_TONE_RE.search(h):
        flags.append('french_or_foreign_phoneme')
    if accent == 'british' and 'r' in h and 'ɹ' not in h:
        # In wav2vec2-espeak, ASCII 'r' in British clips often flags a continental tap/trill
        # (e.g. interpret -> ɪntɛrprɪt, drama -> dramɐ, reread -> rɨrɨd, mozzarella -> motserela, podcast -> prɔdkɑːst)
        flags.append('uk_literal_trilled_r')
    if TONE_DIGIT_RE.search(h) and (len(word) >= 6 or word.lower() in {'erhu', 'qipao', 'siheyuan', 'pinyin', 'guzheng'}):
        flags.append('possible_mandarin_tone_leak')
    sub = classify_nurse_hit(ipa, h, accent)
    if sub is not None:
        flags.append(f'nurse:{sub}')
    return flags


def _self_test() -> None:
    assert classify_nurse_hit('/ɪnˈtɜːprɪt/', 'ɪntɛrprɪt', 'british') == 'er_ɛr_interpret_class'
    assert classify_nurse_hit('/dɪˈzɜːrt/', 'dɪzɔːɹt', 'american') == 'back_round_o_ɔ'
    assert classify_nurse_hit('/ɪnˈtɜːprɪt/', 'ɪntɜːpɹɪt', 'british') is None
    assert 'french_or_foreign_phoneme' in detect_multilingual_leak('entrepreneur', '/ˌɒntrəprəˈnɜː/', 'ɑ̃tʁəpʁənœʁ', 'british')
    assert 'french_or_foreign_phoneme' in detect_multilingual_leak('gourmet', '/ˈɡʊəmeɪ/', 'ɡoʁmɛ', 'british')
    assert 'uk_literal_trilled_r' in detect_multilingual_leak('reread', '/ˌriːˈriːd/', 'rɨrɨd', 'british')
    assert 'uk_literal_trilled_r' in detect_multilingual_leak('podcast', '/ˈpɒdkɑːst/', 'prɔdkɑːst', 'british')
    assert 'possible_mandarin_tone_leak' in detect_multilingual_leak('qipao', '/ˌtʃiːˈpaʊ/', 'tɕhi5phɑu5', 'american')
    assert detect_multilingual_leak('interpret', '/ɪnˈtɜːprɪt/', 'ɪntɜːpɹɪt', 'british') == []
    print('nurse_vowel_gate self-test: PASS')


if __name__ == '__main__':
    _self_test()
