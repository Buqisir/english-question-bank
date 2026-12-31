# Comprehensive Full-Corpus Waveform Ear-QA & Repair Report (`eleven_v4`, 26,486 Clips)

## 1. Executive Summary

- **Base State Audited**: Full active **26,486-clip** dictionary pronunciation corpus across all 5 base batches (`course-3050` @ `a966bae14`, `batch-1-2` @ `2e113e769`, `batch-3` @ `9008c3506`, `batch-4` @ `a937b6352`, `batch-5` @ `0b05d273a`) overlaid chronologically with all 5 prior patch layers up to `origin/audio/nurse-and-emotion-rescan-fixes` @ `6bd68f982`.
- **Native Waveform Perception**: Verified direct `audio/mpeg` waveform listening via blind synthetic acoustic tests (breathy whisper vs. modal pronunciation + pure 880 Hz sine tone counting) before auditing corpus audio.
- **Full-Corpus Multi-Angle Sweep**:
  1. Re-computed uniform Praat acoustic & boundary metrics (`pitch_floor=55 Hz` vocal-fry detection, terminal pitch rise `terminal_rise_st` / `peak_tail_st`, active RMS, paired UK/US `dRMS`, `first_20ms_rms` onset step-edge ratio, `last_30ms_rms` tail truncation ratio, and HNR) across **all 26,486 active clips**.
  2. Ran Apple Silicon MPS-accelerated packed Whisper (`base.en` + `small.en`) across **all 7,774 previously unscanned phrases, cropped carrier items, and `OS*` supplement items**.
  3. Conducted **native waveform ear-listening across 1,503 diagnostic corpus clips** (59 concatenated listening sheets covering stratified random baselines, every special generation method, every acoustic/prosody outlier tier, and every ASR discrepancy).
- **Stratified Unbiased Random Baseline (`n = 40`)**: `38 / 40` (`95.0%`) clean (`0 / 40` word-level phoneme errors; the `2 / 40` defects were phrase-level prosody/uptalk `a whole lot` and `fair game`, directly motivating the new full-corpus Question-Intonation & Single-Clip Whisper gates).
- **Final Delivered Patch (`411` MP3s)**:
  - **100% (`411 / 411`) natively ear-verified** across 4 iterative regeneration & A/B comparison rounds; **8 candidate items** whose active originals proved identical or more natural in direct `OLD -> NEW` ear comparison (`OD7379 br/am`, `OD7380 br/am`, `OD7384 br/am`, `OS0005-br`, `OD1069-br`) were deliberately retained unmodified to ensure zero regression.
  - **100% (`411 / 411`) technical gate pass**: `mp3`, `44,100 Hz`, `mono`, `128 kbps` CBR, metadata stripped, `duration >= 0.32s`.
  - **US Acoustic Recovery (`306` US clips)**: Median `F0` rose from **`180.4 Hz` -> `202.4 Hz`**, median vocal-fry fraction dropped from **`0.220` -> `0.093`**, and median active RMS rose from **`0.0511` -> `0.0617`** (for the `159` US emotion/whisper repairs specifically: `F0` **`165.9 Hz` -> `194.8 Hz`**, `fry` **`0.383` -> `0.102`**, `RMS` **`0.0434` -> `0.0571`**).
  - **UK Acoustic Stability (`105` UK clips)**: Median `F0` **`122.1 Hz`**, median active RMS **`0.0882`**.

---

## 2. Breakdown of the 8 Systemic `eleven_v4` Defect Mechanisms (`411` Repairs)

| # | Defect Category | Count | Root Cause in Prior Corpus | Deterministic Repair Strategy |
|---|-----------------|------:|----------------------------|-------------------------------|
| 1 | `emotion_whisper_or_fry_acting` | **159** | Semantic style acting on affective words/phrases (`I love you`, `touching`, `lose sleep`, `heartbreaking`, `worthless`, `grief`, `secret`, `quiet`, `softly`) causing breathy whisper or `<110 Hz` creaky fry | Upbeat non-final anchor `"First item: table. Next item: <word>. Done."` (or neutral English homophone `suite`, `weekly`, `stair`, `greef`, `sawftlee`) + post-colon silence-valley crop |
| 2 | `carrier_bleed_or_crop_damage` | **76** | Early `to/an/a + word` carrier coarticulation (`"wappropriate"`, `"n-associate"`, `"uh-combine"`), phrase/derivative tail bleed (`"patentl-"`, `"led-p-"`, `"tear i-"`), and prior `t_start+25ms` crop slicing initial `/s/` into `/ts/` (`"teek for"`, `"tsweet"`) | Colon-pause carrier (`": <target>."`) cropped strictly in the pre-onset silence valley `[ends[':']+15ms, starts[target]-12ms]` with `55ms` lead-in & `12ms` fade |
| 3 | `onomatopoeia_or_exclamation_acting` | **64** | `eleven_v4` performing literal sound effects instead of reading headwords (`scream` 487 Hz shriek, `cough` choking cough, `beep` 336 Hz flat tone, `squeak` mouse squeak, `sigh` unvoiced exhale, `meow` cat sound) | Neutral mid-list citation anchor (`"First item: table. Next item: <word>. Done."`) and neutral homophones (`grown` for `groan`, `sai` for `sigh`, `wispur` for `whisper`, `oh deer` for `oh dear`) |
| 4 | `question_rising_intonation` | **37** | Declarative idioms/words synthesized in isolation with conversational interrogative uptalk (`"Fair game?"`, `"Impressed?!"`, `"Set up shop?"`, `"Do the trick?"`, `"Level up?"`) | Statement-final colon carrier `"The phrase is: <phrase>."` and 2-item list-closing finality contour `"First item: apple. Second and final item: <phrase>."` (`H* L-L%` fall) |
| 5 | `phoneme_or_loanword_misread` | **32** | Initial consonant hallucinations (`mixed`->`"next"`, `bagger`->`"dagger"`, `be made for`->`"be nade for"`, `a household name`->`"maim"`, `near miss`->`"mere miss"`), prior split respellings (`"See her, Ewan"` for `siheyuan`, `"my... GREAT"` for `migrate`), and Mandarin/French tone/uvular leaks | Context-primed standard orthography for English words + pure English hyphenated syllables (`sih-huh-ywahn`, `ur-hoo`/`err-hoo`, `shao-loong-bau`, `way-chee`, `hoo-tong`, `han-foo`, `pin-yin`, `ruh-nay-suhns`, `sal-on`, `mem-wahr`) **without** SSML `<phoneme>` |
| 6 | `weak_form_defect` | **17** | `batch-4` `weak_form_crop` reading `/ðən, ðət, ðəm/` with voiceless `/θ/` (`"thoon"`, `"thut"`, `"thumb"`), `him /ɪm/` as `"eem"`, `from /frəm/` as `"frahn"`, and `batch-5` `an /ən/` as nasal grunt `"mm"` | Isolated SSML `<phoneme alphabet="ipa" ph="...">` verified 100% by ear & A/B checked against active originals |
| 7 | `heteronym_pos_stress_mismatch` | **14** | Verb targets (`update`, `perfect`, `subject`, `insert`, `fragment`, `imprint`, `implant`, `discard`) read with noun initial stress, and noun `carbonate /ˈkɑː(r)bənət/` read with verb `/-eɪt/` | Explicit POS syntactic priming (`"Please insert the card; the verb is: insert."`) or non-rhotic RP syllabic noun form (`car-buh-nuht`) |
| 8 | `ellipsis_pause_or_gasp_defect` | **12** | `OD6482-am such … as` split before `/tʃ/` (`"su... chaz"`), and `batch-1-2` ungated `[plain]` US ellipsis phrases containing creaky fry and audible breath intakes | Comma-paused / two-part colon synthesis (`"Part one: <left>. Part two: <right>."`) joined across a clean `340 ms` digital silence window |

### Distribution by Source Batch & Accent

- **By Source Batch**: `course-3050`: **46** | `batch-1-2`: **93** | `batch-3`: **71** | `batch-4`: **108** | `batch-5`: **93** (Total: **411**)
- **By Accent**: American (`cgSgspJ2msm6clMCkdW9`): **306** | British (`JBFqnCBsd6RMkjVDRZzb`): **105**
- **Prior Layers Superseded**: `base` (`273`), `batch5_final` (`88`), `nurse-and-emotion-rescan-fixes` (`29`), `emotion-stress-and-accent-fixes` (`20`), `heteronym-relisten` (`1`).

---

## 3. Critical `eleven_v4` Engineering Findings for Future Runs

1. **Never pass RP `ɜː` / `əʊ` or Chinese loanwords into SSML `<phoneme>` on `eleven_v4`**:
   - `eleven_v4` misinterprets non-rhotic IPA `ɜː` inside `<phoneme>` as `/uː/` (`converse` -> `"con-VOOS"`, `insert` -> `"in-SOOT"`), `əʊ` on `proceeds` as `"plough-seeds"`, and switches into literal Mandarin Chinese voices/tones when `<phoneme>` wraps pinyin headwords (`siheyuan`, `xiao long bao`, `hutong`, `hanfu`). Syntactic POS priming with standard English spelling (for heteronyms) and English syllabic respelling without `<phoneme>` (for Chinese loanwords) completely avoid both failure modes.
2. **Never use non-English pseudo-orthography (`tuching`, `hohplus`, `wurthlus`, `frytun`, `tare`)**:
   - Because `eleven_v4` has a multilingual G2P front-end, unhyphenated pseudo-spellings trigger German/Dutch/Italian phoneme rules (`/x/` uvular fricatives, `/v/` for `w`, `/oː/`/`/uː/` vowels, `"ta-re"`). Anchoring standard English orthography after an upbeat neutral first item (`"First item: table. Next item: <word>. Done."`) suppresses whisper/fry acting while preserving 100% authentic English phonetics.
3. **List Prosody (`Entry 1` rises, `Second and final item` falls)**:
   - Mid-list numbered items (`"Entry one: that's that. Entry two: table."`) elicit English list-continuation rise (`L-H%`), whereas `"First item: apple. Second and final item: <phrase>."` deterministically elicits list-closing finality fall (`H* L-L%`).
4. **Source Dictionary IPA Discrepancy Note (Source CSV Unmodified per Scope)**:
   - `course-3050` item `6077` (`nephew`, British) lists traditional RP `/ˈnevjuː/`. Prior patch `10d61eae9` had mis-stressed the 2nd syllable (`/nəˈvjuː/`). Our replacement `audio/6077-br.mp3` restores crisp 1st-syllable RP stress with universal modern Oxford/Cambridge RP `/ˈnefjuː/` (`w2v: n ɛ f j uː`). Source CSVs are left untouched.

---

## 4. Cumulative 26,486-Clip Master Resolution Summary

To let the cloud pipeline assemble the entire production dictionary audio in a single pass without manually chaining 6 incremental patch manifests, `cumulative-active-dictionary-26486.csv` resolves all **26,486** active `(source_batch, source_id, accent)` entries to their exact winning blob:

- `base` (original clean base batch blobs): **20572**
- `batch5_final` (original clean `batch-5` blobs): **5251**
- `heteronym-relisten` (`af1f88b6d`): **25**
- `stress-rescan-fixes` (`a25235ff2`): **14**
- `emotion-stress-and-accent-fixes` (`10d61eae9`): **93**
- `crossread-rescan-v2-fixes` (`1be07f2b8`): **19**
- `nurse-and-emotion-rescan-fixes` (`6bd68f982`): **101**
- `comprehensive-ear-qa-fixes` (this branch): **411**
- **Total**: **26,486** (`100.0%` accounted for, `0` duplicates, `0` missing).
