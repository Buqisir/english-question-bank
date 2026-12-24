---
name: importing-nck1-papers-droid
description: "Fast NCK1 paper import in Droid: drives scripts/import-pipeline/fast-import.mjs (prep, after-proofread, finish, submit, report, soft-publish) for a scanned-PDF paper with listening audio through Source Materialization, the four frozen PDFs, a Review revision and the preprocessing report, with two rounds of parallel subagents. The Review target is the worktree binding (local runtime or production via the import_agent account). Use when the Owner asks Droid to 导题/试导 papers; after a production submit the import account soft-publishes to staff, and public publication stays with the Owner."
---

# Importing NCK1 papers in Droid (fast path)

Follow `docs/import/droid-fast-path.md`; `docs/import/agent-contract.md` remains the
authority. Talk to the Owner in Chinese. The only publication step is the staff-only
soft publication below (Owner 2026-12-07, BUB-379); never publish public, promote, or use
the Owner's review-page controls or the shipping token.

Review commands go to the origin in `.amp/import-review-origin`. A loopback origin is
the local runtime. Any other origin is production, reached as the `droid-import`
import_agent account (password in Keychain service `eqbank-import-agent`); submit
there only for papers inside a current Owner batch authorization.

## Loop

1. `fast-import.mjs prep <id> --audio <file> --proofreaders <N> --general-workers -- <init args>`
   Choose N based on source-page density and available concurrency. Dispatch all
   printed round-1 proofreading prompts. Several papers may prep at once; prep never contacts Review.
2. `fast-import.mjs after-proofread <id>`. Exit code 2 means a judgement stop: inspect
   the source page, fix the Materialization, log it in
   `imports/ocr-proofread/<id>/materialization-edits.json`, rerun with `--issues-resolved`.
   A paper with figures also stops once for a look at the recut sheets: when every frame holds the
   whole drawing, rerun with `--figures-checked`; otherwise widen `figureRegion` and redo from compile.
   The cut is only what a figure is drawn from: the next stop asks for each one as a native table, a
   figure block or a high-resolution picture. Follow [figure drawing](../../../docs/import/figure-drawing.md);
   someone who did not draw them looks at the sheets, then rerun with `--drawings-checked`.
   An application-writing notice that says part of the answer is printed (「已写好」「已给出」
   「按如下格式」) over an empty box stops here too (rule G1, Owner 2026-12-21, BUB-558). It never
   means the box was printed empty. Look for the original first: question pages, answers, answer
   sheet, then another copy of the same paper (our PDF may have dropped it). Not found: a letter or
   email gets 「Dear X,」/「Yours,」/「Li Hua」 from the prompt, a title the prompt states is printed;
   anything else stays empty and goes to the Owner, never invented. The Stop prints the commands,
   which record the source (original, from the prompt, Owner). No output prints a 「未收录」 note.
   Rule G2 (BUB-615) stops here when a printed line sits in the wrong half of the writing box, or
   several lines were stored as one. Read the page: title, salutation and opening are above the
   writing lines, closing and signature below; a diary date may really be on top. Give one role per
   printed line: `writing-given-places.mjs <paperDir> --roles "salutation,closing" --reason "…" --write`.
   A first prompt paragraph holding only the question number is skipped by the page and PDFs; leave it.
   Dispatch the printed round-2 prompts (summaries, metadata, listening) in parallel.
   Summary workers also write 6–8 Chinese keywords per group and a one-sentence Chinese
   gist for application writing (`groupNotes`, Owner 2026-12-07). When `finish` rejects
   them, return the listed problems to that part's worker to fix `groupNotes` only.
   After `finish`, two independent small workers each write 8 Chinese search phrases and 1–2
   English keywords per group from the profile text only (BUB-382,
   `prompts/group-search-phrases-v1.md`); the orchestrator checks each and sends it back once.
   Missing or failing phrases only warn; `submit` uploads the union of what passed.
   `finish` then embeds similar-passage vectors locally (`npm ci --prefix scripts/similar`
   once; ~600 MB model on first run; unchanged groups are reused). `submit` re-embeds in
   place, refuses a production push without vectors matching the current summaries and
   metadata, and uploads them after the push; an upload failure only warns. After installing
   the dependency just rerun `finish` or `submit`; no `--redo-from` is needed.
3. A listening group left `review_required` because its first reading drifts at a
   window boundary: `fast-import.mjs asr-extra <id> --start … --end … --tag …`, then
   resume that worker with the new evidence paths. Judge the boundary as described
   in Rules; do not leave it to the Owner.
   Since BUB-478 (2026-12-11) a printed line wrap is no longer a sentence boundary. An
   unsealed candidate imported before that, with wraps in its transcript, stops at the
   round-2 listening prompt or reports `sentences must match the program alignment`.
   That is expected: rerun its listening round; stored translations follow their ranges.
4. Run `fast-import.mjs finish <id>`. Inspect every page of the four contact sheets and
   the printed writing-reference outline. Then, on the local binding, run `preview-local`,
   `report --local-only` and `lecture <id>` until `status: done`: every new paper carries its
   reviewed lectures before the production submit, so only one version goes online (Owner
   2026-12-23, BUB-625; [contract](../../../docs/import/agent-contract.md#当前公共卷增量与消费者)).
   `submit` stops when any group has none. Then run `cards <id>` for the reading cards
   (BUB-694); they never hold up the submission, and the done sheet lists them when missing.
5. Nothing blocking: `fast-import.mjs submit <id>` uploads the Candidate and captures
   Screen tiles. Inspect the tiles.
6. `fast-import.mjs report <id> --screen "<what was checked>" --pdf "<what was checked>"`.
7. Production target only: `fast-import.mjs soft-publish <id>` publishes the submitted
   Candidate to staff (visible to the Owner only). If it does not answer published,
   report the operationId to the Owner and do not rerun it.
8. `fast-import.mjs walk <id>` (batch-run does it after soft-publish) walks the staff page,
   the four PDFs, the answers and the listening edges read-only with
   `scripts/paper-walk/run-paper-walk.mjs`, one paper at a time. It writes
   `walk-findings.json` (each finding's root cause and route: repair, Owner or site-wide code
   ticket), `summary.md` and `hard-publish-walk-report.json` (the report D8 agent hard publish
   takes). Without `EQBANK_AGENT_CLOUD_PASSWORD` it skips; run it from a cloud session then.
   Findings routed to repair go to `scripts/import-pipeline/repair-from-walk.mjs` (when present),
   which soft-publishes a new revision; that revision is walked again, at most 2 rounds, then
   whatever is left goes to the Owner. Report the summary; answer changes outside the
   Owner-approved rules go to the Owner.
9. The walk ends with the done sheet (`fast/done-sheet.md`, BUB-626); rerun it with
   `fast-import.mjs done-check <id>` (`--no-fix` only reads). It judges what is online now. A
   paper with any 缺 or 过期 item is not imported: fix the item, or write the conclusion to
   `fast/done-decisions.json` (format in `.agents/skills/importing-papers-cloud/SKILL.md` §5),
   and check again. 等批量补 (sense judging, blank checks, new PDFs never made; the recording check of a paper first uploaded before 2026-12-25) does not hold the paper
   back, but sense judging and the new PDFs must be there before it goes public. batch-run lists unfinished sheets from the stored copies; it asks
   production again only for papers named in `run --submit --recheck-done <paperId,…>` (BUB-626 review,
   2026-12-23: a plain rerun used to query and backfill every unfinished paper of the batch).

After any upstream fix, rerun with `--redo-from <step>`; authored round-2 parts are
reused by ID, so do not redispatch workers.

## Rules

- Keep every CLI gate; do not add re-checks the CLI already enforces.
- Workers write only their own output file and run check-only commands; the
  orchestrator owns every write to the paper directory.
- A failure the orchestrator cannot classify: read `fast/logs/<step>.log`, fix the
  cause (tool or data), and record it; never edit outputs to get past a gate.
- Production runs on a 2 GB host whose paper-status endpoint hashes every revision
  file and projects the revision on the request thread. Run Review-bound steps
  (after-proofread, submit, report) for one paper at a time, never bulk-read
  `GET /api/import-agent-reviews/papers/<id>` for other papers, and do not retry a
  slow read. Its OCR confirmations leave out `confirmation.documents` and
  `correctionReport.entries` (marked `documentsOmitted` / `entriesOmitted`); one revision's full
  receipt is `GET /api/import-agent-reviews/revisions/<id>/ocr-confirmation`. For source dedup read `universal-source-manifest.json` through
  `GET /api/import-agent-reviews/revisions/<id>/files?path=…`.
- Sources are circulated copies, not the exam's original print (Owner 2026-11-11).
  Correct obvious circulation errors (stray punctuation, glued or split words,
  misspellings, OCR-like character slips, a plainly missing word) to the intended
  text and log each in the proofread report as original → corrected with the
  reason. Keep the source wording only when the fix is genuinely ambiguous or could
  change the meaning, and record why. Effective answer changes follow the
  [root approval rule](../../../AGENTS.md#product-and-import-boundaries).
  (Owner 2026-12-04 定.)
- Listening boundaries are judged by the agent to 0.01 s, not handed to the Owner
  (Owner 2026-11-28). Evidence: Parakeet TDT v2 word-level ASR and faster-whisper large-v3-turbo
  word times over about 3 s on each side of the boundary (Parakeet times run about
  0.3 s late; energy decides the time), plus the ffmpeg `silencedetect` or
  `astats` energy envelope; rerun a drifting window with `asr-extra`. A start sits in
  the silence before the first word and excludes the "Text N" announcement; an end
  sits 0.15–0.3 s after the last word's decay, inside silence, before the next
  announcement. When the engines disagree on a word, the printed transcript decides
  the word and the energy envelope decides the time. Record one line per boundary:
  word, time, silence span. Use a v8 machine cut as-is if it is already inside
  silence, clips no word and includes no spoken cue. Do not narrow it toward
  +0.15–0.3 s. This listening correction can replace a previously submitted
  cut in a new revision after the agent checks the evidence.
- Never keep a cut that clips a word to preserve lecture sentence timings, an older
  spelling-review binding or a packaging gate. Realign that segment's sentence
  start/end times to the new cut (text unchanged) and submit them together. If
  tooling produces the wrong output, fix it under the
  [root delivery rule](../../../AGENTS.md#ship-to-main), retain the gate and report
  the fix. (Owner 2026-12-04 定.)
- Use `listening-owner-review-pack.mjs` only when both readings physically have no
  silence to cut in (overlapping speech, music over words), serve the pack at
  `http://127.0.0.1:19080/`, and say why. Engine disagreement, window
  drift and lecture-timing conflicts do not qualify.
- No formal verification suites before the Owner says Ship.

## Deliver

Report in Chinese: the Screen link, the four PDF paths with page counts, the
preprocessing report path, the revision id and its Review target, retained doubts,
total time, and every check as done, skipped or limited.
