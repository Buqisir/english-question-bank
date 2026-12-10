"""Rules of connected-speech labelling, with a fixed dictionary instead of espeak-ng.

    python3 -I scripts/connected-speech/rules_test.py
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import rules  # noqa: E402

DICT = {'yes': 'jɛs', 'i': 'aɪ', 'do': 'du', 'that': 'ðæt', "i'm": 'aɪm', 'here': 'hɪɹ', 'off': 'ɔf', 'and': 'ænd', 'on': 'ɑn', 'should': 'ʃʊd', 'go': 'ɡoʊ',
        'get': 'ɡɛt', 'it': 'ɪt', 'car': 'kɑɹ', 'park': 'pɑɹk', 'four': 'fɔɹ', 'door': 'dɔɹ', 'store': 'stɔɹ', 'more': 'mɔɹ',
        'first': 'fɚst', 'start': 'stɑɹt', 'later': 'leɪtɚ'}


def canon(word):
    return rules.tokenize_ipa(DICT[word])


def toks(ipa):
    return [[p, 0, 0] for p in rules.tokenize_ipa(ipa)]


def heard(base, koel=None, lv60=None, variants=None):
    primary = {v: toks(base) for v in rules.VARIANTS}
    for v, ipa in (variants or {}).items():
        primary[v] = toks(ipa)
    out = {'primary': primary}
    if koel is not None:
        out['koel'] = toks(koel)
    if lv60 is not None:
        out['lv60'] = toks(lv60)
    return out


class RulesTest(unittest.TestCase):
    def test_words_carry_utf16_offsets(self):
        self.assertEqual(rules.words('That I’m here.'), [('That', 0, 4), ("I'm", 5, 8), ('here', 9, 13)])
        self.assertEqual(rules.words('😀 get it'), [('get', 3, 6), ('it', 7, 9)])
        self.assertEqual(rules.words('W: Get it.\nM: A car.'), [('Get', 3, 6), ('it', 7, 9), ('A', 15, 16), ('car', 17, 20)])

    def test_flap_and_link_with_a_voter_are_tier_a(self):
        h = heard('ðæɾaɪmhɪɹ', koel='ðæɾaɪmhɪɹ', lv60='ðætaɪmhɪɹ')
        marks, counts = rules.score_sentence("That I'm here", h, canon, 'us')
        kinds = {(m['type'], m['from'], m['to']) for m in marks}
        self.assertIn(('flap', 0, 4), kinds)
        self.assertIn(('link', 0, 8), kinds)
        flap = next(m for m in marks if m['type'] == 'flap')
        self.assertEqual(flap['heard'], 'ðæɾ')
        self.assertEqual(flap['votes']['voters'], ['koel'])

    def test_no_link_across_punctuation_or_a_pause(self):
        h = heard('jɛsaɪdu', koel='jɛsaɪdu', lv60='jɛsaɪdu')
        self.assertNotIn('link', {m['type'] for m in rules.score_sentence('Yes, I do.', h, canon, 'us')[0]})
        self.assertIn('link', {m['type'] for m in rules.score_sentence('Yes I do.', h, canon, 'us')[0]})
        self.assertIn('link', {m['type'] for m in rules.score_sentence('Yes-I do.', h, canon, 'us')[0]})
        timed = [['j', 0.0, 0.1], ['ɛ', 0.1, 0.2], ['s', 0.2, 0.3], ['aɪ', 0.9, 1.0], ['d', 1.0, 1.1], ['u', 1.1, 1.2]]
        paused = {'primary': {v: timed for v in rules.VARIANTS}, 'koel': timed, 'lv60': timed}
        self.assertNotIn('link', {m['type'] for m in rules.score_sentence('Yes I do.', paused, canon, 'us')[0]})

    def test_without_a_voter_it_is_tier_b_and_not_marked(self):
        h = heard('ðæɾaɪmhɪɹ', koel='ðætaɪmhɪɹ', lv60='ðætaɪmhɪɹ')
        marks, counts = rules.score_sentence("That I'm here", h, canon, 'us')
        self.assertNotIn('flap', {m['type'] for m in marks})
        self.assertEqual(counts.get(('flap', 'B')), 1)

    def test_unstable_cuts_are_dropped(self):
        h = heard('ðæɾaɪmhɪɹ', koel='ðæɾaɪmhɪɹ', variants={'wide': 'ðætaɪmhɪɹ', 'slow': 'ðætaɪmhɪɹ'})
        marks, counts = rules.score_sentence("That I'm here", h, canon, 'us')
        self.assertNotIn('flap', {m['type'] for m in marks})
        self.assertNotIn(('flap', 'B'), counts)

    def test_british_segments_need_koel_not_lv60(self):
        h = heard('ðæɾaɪmhɪɹ', koel='ðætaɪmhɪɹ', lv60='ðæɾaɪmhɪɹ')
        self.assertIn('flap', {m['type'] for m in rules.score_sentence("That I'm here", h, canon, 'us')[0]})
        self.assertNotIn('flap', {m['type'] for m in rules.score_sentence("That I'm here", h, canon, 'uk')[0]})
        self.assertNotIn('flap', {m['type'] for m in rules.score_sentence("That I'm here", h, canon, 'unknown')[0]})

    def test_weak_form_and_strong_and_not_weak(self):
        weak = heard('ɔfənɑn', koel='ɔfənɑn')
        self.assertIn('weak', {m['type'] for m in rules.score_sentence('off and on', weak, canon, 'us')[0]})
        strong = heard('ɔfændɑn', koel='ɔfændɑn')
        self.assertNotIn('weak', {m['type'] for m in rules.score_sentence('off and on', strong, canon, 'us')[0]})

    def test_glottal_needs_a_t_in_position(self):
        before_consonant = heard('ɡɛʔkɑɹ', koel='ɡɛʔkɑɹ')
        self.assertIn('glottal', {m['type'] for m in rules.score_sentence('get car', before_consonant, canon, 'us')[0]})
        # Word-final t before a vowel is a flap position, not a glottal one.
        before_vowel = heard('ɡɛʔɪt', koel='ɡɛʔɪt')
        self.assertNotIn('glottal', {m['type'] for m in rules.score_sentence('get it', before_vowel, canon, 'us')[0]})

    def test_accent_from_coda_r(self):
        ws = rules.words('car park four door store more first start later')
        us = toks('kɑɹpɑɹkfɔɹdɔɹstɔɹmɔɹfɚststɑɹtleɪtɚ')
        uk = toks('kɑpɑkfɔdɔstɔmɔfəststɑtleɪtə')
        kept, total = rules.coda_r(ws, us, canon)
        self.assertEqual(rules.accent(kept, total), 'us')
        kept, total = rules.coda_r(ws, uk, canon)
        self.assertEqual(rules.accent(kept, total), 'uk')
        self.assertEqual(rules.accent(2, 3), 'unknown')

    def test_text_sha_matches_server(self):
        # Same value as server/listening-connected-speech/store.mjs sentenceTextSha (checked there too).
        self.assertEqual(rules.text_sha('That I’m here.'), '39acebbfbf4065a7')


if __name__ == '__main__':
    unittest.main()
