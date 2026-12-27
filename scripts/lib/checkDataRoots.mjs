// Where server/api.mjs keeps its own files, all under one check's temp directory. Without these it
// falls back to this checkout's data/, which every check shares: six checks opened the same
// data/import-ops.sqlite, and a leftover data/logs/similar-feedback failed 11 assertions of
// verify-launch-deploy (BUB-582, 2026-12-22). Spread right after ...process.env; the check's own
// settings follow and win. scripts/verify-architecture-housekeeping.mjs requires it.
// The import below gives each check its own startup lock. The default one is shared by the whole machine:
// of two checks starting servers in the same second, the loser skipped ensureDatabaseShape and then
// answered 500 "no such column: ai_difficulty_score" (verify-pa-only-add-detail-consistency, 2026-12-27).
import './reviewTestLockRoot.mjs'
import path from 'node:path'

export const checkDataRoots = (dir) => {
  const root = path.join(dir, 'api-data')
  return {
    QUESTION_BANK_IMPORT_OPS_DB: path.join(root, 'import-ops.sqlite'),
    QUESTION_BANK_IMPORT_OPS_ROOT: path.join(root, 'import-ops/files'),
    QUESTION_BANK_USER_SPACE_ROOT: path.join(root, 'user-space/files'),
    QUESTION_BANK_SIMILAR_FEEDBACK_ROOT: path.join(root, 'logs/similar-feedback'),
    QUESTION_BANK_SEARCH_QUERY_LOG_ROOT: path.join(root, 'logs/search-queries'),
    QUESTION_BANK_IMPROVEMENT_LOG_ROOT: path.join(root, 'logs/improvement'),
    QUESTION_BANK_VECTOR_HEALTH_STATE: path.join(root, 'logs/vector-health-state.json'),
    QUESTION_BANK_CANONICAL_VALIDATED_CACHE: path.join(root, 'cache/canonical-validated'),
    QUESTION_BANK_LISTENING_DICTATION_CACHE: path.join(root, 'cache/listening-dictation'),
    QUESTION_BANK_PAPER_TRANSLATION_DATA_DIR: path.join(root, 'paper-translation'),
  }
}
