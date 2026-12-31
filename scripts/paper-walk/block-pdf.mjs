// The new three PDFs (BUB-524) of the version online, checked with check-pack.mjs. Shared by the walk and
// the done sheet: the pack is usually built the night after a paper's walk, so `done-check` checks what
// the walk could not (BUB-627). Reads the way the pack script does, also with the site switch off.
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { checkPack } from './check-pack.mjs'

export const PACK_CHECK_FILE = 'pack-check.json'

/**
 * @param {{ paperId: string, publicationDigest?: string, revisionId?: string, listening: boolean, dir: string,
 *   getJson: (url: string) => Promise<object>, getFile: (url: string, file: string) => Promise<void>, check?: typeof checkPack }} input
 * @returns {Promise<{ status: 'absent'|'ran', reason: string, problems: string[], warnings: string[] }>}
 *   Names the version it must belong to by publicationDigest (the page that is open) or by revisionId (just published).
 *   absent: no pack, a disabled one, or revisionId is no longer the version online. A finished check is written to dir with the pack's own sha256.
 */
export async function checkOnlinePack({ paperId, publicationDigest, revisionId, listening, dir, getJson, getFile, check = checkPack }) {
  const url = `/api/import-agent-reviews/papers/${encodeURIComponent(paperId)}/pdf-upgrade-pack`
  const { source, pack, plans } = await getJson(url)
  const absent = (reason) => ({ status: 'absent', reason, problems: [], warnings: [] })
  if (revisionId && source.revisionId !== revisionId) return absent('线上已经换成别的版本')
  if (!pack) return absent('本卷还没有')
  if (pack.status !== 'active') return absent('本卷的已停用，读者看不到')
  if (!revisionId && source.publicationDigest !== publicationDigest) throw new Error('新三款 PDF 对应的版本和打开的页面不是同一版')
  mkdirSync(dir, { recursive: true })
  for (const edition of Object.keys(pack.pageCounts)) await getFile(`${url}?edition=${edition}`, path.join(dir, `${edition}.pdf`))
  const { problems, warnings, pages } = check(dir, { pageCounts: pack.pageCounts, plans, tiers: Object.fromEntries(Object.entries(plans || {}).map(([edition, plan]) => [edition, plan.tier])) })
  if (listening && !Object.hasOwn(pack.pageCounts, 'listening8')) problems.push('本卷有听力，却没有带听力的两款')
  writeFileSync(path.join(dir, PACK_CHECK_FILE), `${JSON.stringify({ paperId, packSha256: pack.manifestFile.sha256, checkedAt: new Date().toISOString(), problems, warnings, pages }, null, 2)}\n`)
  return { status: 'ran', reason: Object.entries(pages).map(([edition, count]) => `${edition} ${count} 页`).join('、'), problems, warnings }
}
