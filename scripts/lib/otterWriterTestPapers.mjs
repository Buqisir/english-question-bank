// verify-otter-index: the writer worker's loadPaper in tests. Papers are JSON files the test writes,
// <paperAssetsDir>/otter-test-papers/<paperId>@<version>.json; a missing file is an unpublished paper (null).
import { readFileSync } from 'node:fs'
import path from 'node:path'

export async function loadPaper({ paperAssetsDir }, ref) {
  try {
    const paper = JSON.parse(readFileSync(path.join(paperAssetsDir, 'otter-test-papers', `${ref.paper_id}@${ref.version_name}.json`), 'utf8'))
    return { ...paper, visibility: ref.visibility }
  } catch { return null }
}
