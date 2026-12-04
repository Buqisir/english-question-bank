# BUB-324 offline evaluation

Run the offline contract checks with Node 24.22.3.

```sh
node scripts/search-local/verify.mjs
npm --prefix scripts/search-local ci --ignore-scripts --no-audit --no-fund
node --test scripts/search-local/verify-regressions.mjs scripts/search-local/verify-boundaries.mjs scripts/search-local/verify-context.mjs
node scripts/search-local/verify-v2.mjs
node scripts/search-local/verify-v2.mjs --minisearch
node scripts/search-local/browser.mjs "/absolute/path/to/an/existing/Chromium"
```

The npm installation is isolated to this evaluation directory. MiniSearch is pinned for comparison. The browser runs a single localhost fixture server that serves only the allowlisted evaluation modules and fixtures. It does not run the workbench or use its data.

The browser measures 100, 300 and 1000 search groups, in that order. Within each size the posting index runs first, followed by MiniSearch. Every engine/size pair opens a fresh page and measures build time, the first query, and each of three runs of the same 76 draft queries and four pressure queries. Six additional fresh 1000-group pages measure cold English high-frequency, Chinese high-frequency, and constrained relaxation queries for both engines. A synchronous sample covers parse through rank and result packaging on the browser main thread. The 1000-group check uses the maximum, including the cold checks, with a 16 ms exclusive limit. The script prints the JSON evidence even if this limit fails. Transport, the engine's serialized index (`indexBytes`), and the serialized representation of the shared per-document field evidence (`fieldEvidenceBytes`) are reported in UTF-8 and gzip outside the timers. The field evidence contains text and term counts used for ranking. Neither serialization measures resident heap size or includes the projected documents and lookup map. End-to-end input and paint are outside this offline measurement.

The fixed corpus contains original short passages and deterministic synthetic groups. The 300-group corpus starts with the exact 100-group corpus, and the 1000-group corpus starts with the exact 300-group corpus. Authored metadata supplies word-count cases without implying that the short original excerpts are complete passages. Synthetic text varies by place, occupation, materials, tools and sentence structure. The background text is deliberately easier to generate and less varied than real exams. The same documents, fields, term processing, exact filters and result grouping are used by both engines.

`test-fixtures/search-local/golden-draft.json` preserves the first synthetic draft for comparison. The approved 80-query v2 and its authorized offline snapshot are identified by Git object `dd92cb6e0`. They are the semantic acceptance reference and are kept separate from the synthetic browser workload. The browser's synthetic parse metric checks normalized conditions, residual fragments, parse notices and source span integrity. nDCG@10 and MRR@10 cover judged relevant exact results. The report counts exact-empty and similar-result outcomes separately and lists differences by relaxation attempt. Unjudged hits count as zero relevance.

The v2 verifier requires that Git object locally and reads only its approved golden directory. It maps field names at the test boundary, then checks the condition values actually returned by the parser, including any inferred condition with source evidence, residual text, required notices, original spans, exact prefix, relevance tiers and declared relaxation attempts. It reports nDCG@10 and MRR@10 using v2's relevant IDs and ordered tiers. It does not fetch the object, persist the inventory, or change CI.
