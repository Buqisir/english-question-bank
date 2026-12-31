// Review-bundle file registry (storage rules S3/S7, Owner 2026-12-09).
//
// Every file an import sends for review is registered here with: its tier
// (who needs it), how long it is kept, and a byte budget. Plain data, so a
// new file type is one reviewed line. The producer refuses an unregistered
// path, a file over budget, or a JSON file that embeds a long base64 run
// (binary bytes belong in their own file, referenced by sha256: rule S1).
// Why: production 2026-12-09 held ~11 GiB of base64 copies inside Source
// Captures and 3.7 GiB of old full-detail listening rule files.
//
// Tiers: publication = read by the live site; review = review page, repair,
// re-publication; debug = diagnostics, conclusions retained, detail may go;
// derived = can be rebuilt from other registered files.
// Retention: latest = kept while the revision is latest, published or a
// rollback target (daily import-ops prune handles the rest).

const MiB = 1024 * 1024
export const EMBEDDED_BASE64_RUN_LIMIT = 64 * 1024

const entry = (category, tier, maxBytes, extra = {}) => ({ category, tier, retention: 'latest', maxBytes, ...extra })

// First match wins. `role` matches the manifest role, `path` the relative path.
export const REVIEW_FILE_REGISTRY = Object.freeze([
  { path: /^source\/listening-audio\.(mp3|m4a|wav)$/, ...entry('listening_audio_original', 'review', 64 * MiB) },
  { path: /^source\/[^/]+\.image-bundle\.json$/, ...entry('source_image_bundle', 'review', 64 * MiB,
    { embeddedBase64: 'legacy' }) },
  { path: /^source\/renditions\/[^/]+\.pdf$/, ...entry('source_rendition', 'derived', 64 * MiB) },
  { path: /^source\/[^/]+\/page-\d+\.(png|jpe?g|webp)$/, ...entry('source_page_image', 'review', 32 * MiB) },
  { path: /^source\/[^/]+\.(pdf|docx|png|jpe?g|webp)$/, ...entry('source_original', 'review', 64 * MiB) },
  { path: /^materialization\/listening-audio\/playback\.mp3$/, ...entry('listening_audio_playback', 'publication', 64 * MiB) },
  { path: /^materialization\/listening-audio\/[^/]+\.json$/, ...entry('listening_audio_evidence', 'review', 8 * MiB) },
  { path: /^materialization\/nck1-ocr-source-evidence-v\d+\.json$/, ...entry('ocr_evidence', 'review', 32 * MiB) },
  { path: /^materialization\/media\/[^/]+$/, ...entry('content_media', 'publication', 16 * MiB) },
  { path: /^materialization\/[^/]+\.json$/, ...entry('materialization', 'review', 16 * MiB) },
  // Writing reference figures cropped from the official answers PDF, named by
  // their SHA beside source-references-v1.json (BUB-493, rule S1/S2; was base64).
  { path: /^source-references\/figures\/[a-f0-9]{64}\.png$/, ...entry('source_reference_figure', 'publication', 2 * MiB) },
  { path: /^products\/[^/]+\.pdf$/, ...entry('pdf_product', 'publication', 32 * MiB) },
  { path: /^products\/[^/]+\.json$/, ...entry('pdf_product_manifest', 'publication', 1 * MiB) },
  // Current producers upload only the rule summary (listening-rule-evidence-v2);
  // older full-detail files stay readable when a repair retains them.
  { path: /^listening-review-evidence\/[^/]+-rule\.json$/, ...entry('listening_rule', 'debug', 4 * MiB,
    { legacy: { marker: 'listening-rule-evidence-v2', maxBytes: 64 * MiB } }) },
  { path: /^listening-review-evidence\/[^/]+\.json$/, ...entry('listening_window_evidence', 'debug', 4 * MiB) },
  { role: /^analyzed_package_/, ...entry('analyzed_package_member', 'review', 64 * MiB) },
  { path: /^[^/]+\.json$/, ...entry('review_json', 'review', 16 * MiB) },
])

export function classifyReviewFile(file) {
  return REVIEW_FILE_REGISTRY.find(item =>
    (item.path && item.path.test(file?.path || '')) || (item.role && item.role.test(file?.role || ''))) || null
}

// Longest run of base64 alphabet characters; JSON text and numbers never
// produce runs this long, embedded binary always does.
export function longestBase64Run(bytes) {
  let longest = 0
  let run = 0
  for (let index = 0; index < bytes.length; index += 1) {
    const c = bytes[index]
    if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 43 || c === 47 || c === 61) {
      run += 1
      if (run > longest) longest = run
    } else run = 0
  }
  return longest
}

/** Returns human-readable issues for one file; `bytes` enables content checks. */
export function auditReviewFile(file, bytes = null) {
  const spec = classifyReviewFile(file)
  if (!spec) return [`${file.path}: 未登记的送审文件类型（加到 shared/import-storage/reviewFileRegistry.mjs 并写明层级、保留、预算）`]
  const issues = []
  let maxBytes = spec.maxBytes
  if (spec.legacy && bytes && !Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).includes(spec.legacy.marker)) {
    maxBytes = spec.legacy.maxBytes
  }
  if (file.byteLength > maxBytes) {
    issues.push(`${file.path}: ${(file.byteLength / MiB).toFixed(1)} MiB 超过 ${spec.category} 预算 ${(maxBytes / MiB).toFixed(1)} MiB`)
  }
  if (bytes && file.path.endsWith('.json') && spec.embeddedBase64 !== 'legacy'
    && longestBase64Run(bytes) >= EMBEDDED_BASE64_RUN_LIMIT) {
    issues.push(`${file.path}: JSON 里内嵌了大段 base64（二进制应单独成文件、按哈希引用）`)
  }
  return issues
}

export function auditReviewFiles(files, readBytes = () => null) {
  return files.flatMap(file => auditReviewFile(file, readBytes(file)))
}
