# BUB-324 offline evaluation

Run the offline contract checks with Node 24.22.3.

```sh
node scripts/search-local/verify.mjs
npm --prefix scripts/search-local ci --ignore-scripts --no-audit --no-fund
node scripts/search-local/browser.mjs "/absolute/path/to/an/existing/Chromium"
```

The npm installation is isolated to this evaluation directory. MiniSearch is pinned for comparison. The browser runs a single localhost fixture server that serves only the allowlisted evaluation modules and fixtures. It does not run the workbench or use its data.

The browser measures 100, 300 and 1000 search groups, in that order. Within each size the posting index runs first, followed by MiniSearch. Every engine/size pair opens a fresh page and measures build time, the first query, and each of three runs of the same 76 judgment queries and two pressure queries. Two additional fresh 1000-group pages each use the high-frequency query as the first call. A synchronous sample covers parse through rank and result packaging on the browser main thread. The 1000-group check uses the maximum, including the cold checks, with a 16 ms exclusive limit. The script prints the JSON evidence even if this limit fails. Transport and serialized index sizes are reported in UTF-8 and gzip, separately from build and query time. End-to-end input and paint are outside this offline measurement.

The fixed corpus contains original short passages and deterministic synthetic groups. The 300-group corpus starts with the exact 100-group corpus, and the 1000-group corpus starts with the exact 300-group corpus. Authored metadata supplies word-count cases without implying that the short original excerpts are complete passages. Synthetic text varies by place, occupation, materials, tools and sentence structure. The background text is deliberately easier to generate and less varied than real exams. The same documents, fields, term processing, exact filters and result grouping are used by both engines.

`test-fixtures/search-local/golden-draft.json` contains proposed judgments, not an accepted quality gate. The parse metric checks the normalized conditions, residual fragments and parse notices. nDCG@10 and MRR@10 cover queries with judged relevant exact results. The report counts exact-empty and similar-result outcomes separately. Unjudged hits count as zero relevance. Review the queries and grades before setting thresholds.
