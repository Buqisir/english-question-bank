#!/usr/bin/env node
// BUB-524 stage B: build or roll back ONE paper's PDF upgrade pack (无听力大字 /
// 有听力小字 / 有听力大字) on the server. One paper per run; never loop this over
// the bank (project rule: no bulk iteration of production APIs).
//
//   node scripts/import-pipeline/pdf-upgrade-pack.mjs <paperId>            # build (about 1 minute)
//   node scripts/import-pipeline/pdf-upgrade-pack.mjs <paperId> --status   # read only
//   node scripts/import-pipeline/pdf-upgrade-pack.mjs <paperId> --disable  # serve the old products again
//   node scripts/import-pipeline/pdf-upgrade-pack.mjs <paperId> --enable
//   node scripts/import-pipeline/pdf-upgrade-pack.mjs <paperId> --dry-run  # plans only, nothing stored; compares with the recorded pack
//   While the site is being updated (503 SERVER_YIELDING) it waits by itself, up to 25 minutes (BUB-677).
//   While another paper's pack is being built (409 PDF_UPGRADE_PACK_BUSY) it waits by itself, up to 10 minutes.
//   Exit 75: still busy after that, or the server stayed short of memory for 3 tries (60 s apart); nothing was
//   built or changed, run again later.
//   Any of these with --revision <id>: only while that revision is online, else exit 78 and nothing is touched.
//   While readers still get the last version's pack (BUB-766), a new one with more pages is refused (409
//   PDF_UPGRADE_PACK_MORE_PAGES) and the paper waits for the Owner; with their yes: --accept-more-pages.
//   Exit 76: the connection broke, so a build may still finish. Exit 77: this version has no pack.
//   node scripts/import-pipeline/pdf-upgrade-pack.mjs <paperId> --download <edition> <out.pdf>
//     # read only; works with the switch off and for a disabled pack (for checking)
//
// Env: EQB_ORIGIN (default https://eqbank.cc), EQB_WALK_USERNAME (default
// agent-cloud; an import_agent or Owner account), EQBANK_AGENT_CLOUD_PASSWORD.
// Building works with EQB_BLOCK_PDF_PRODUCTS off; serving needs it on.
import { cloudSecret } from '../lib/cloudEnv.mjs'
import { fetchThroughDeploy } from '../lib/serverYielding.mjs'
import { PACK_EXIT, isPackBusy, postPack } from './lib-pdf-upgrade-pack.mjs'
import { writeFileSync } from 'node:fs'

const args = process.argv.slice(2)
const at = args.indexOf('--revision')
const revision = at < 0 ? null : args.splice(at, 2)[1]
const morePagesAt = args.indexOf('--accept-more-pages')
const acceptMorePages = morePagesAt >= 0 && Boolean(args.splice(morePagesAt, 1))
const [paperId, flag, edition, outFile] = args
const origin = process.env.EQB_ORIGIN || 'https://eqbank.cc'
const fail = (message, code = 1) => { console.error(message); process.exit(code) }
const download = flag === '--download'
if (!/^paper-[a-z0-9._-]+$/.test(paperId || '') || (at >= 0 && !/^rev-/u.test(revision || '')) || ![undefined, '--status', '--disable', '--enable', '--download', '--dry-run'].includes(flag)
  || (acceptMorePages && flag) || (download && (!['noListening8', 'listening8', 'listeningComfort'].includes(edition) || !outFile))) {
  fail('用法：pdf-upgrade-pack.mjs <paperId> [--accept-more-pages|--status|--disable|--enable|--dry-run|--download <noListening8|listening8|listeningComfort> <out.pdf>]')
}
if (!cloudSecret('EQBANK_AGENT_CLOUD_PASSWORD')) fail('没有 EQBANK_AGENT_CLOUD_PASSWORD')

const login = await fetch(`${origin}/api/auth/login`, { method: 'POST', redirect: 'error',
  headers: { 'content-type': 'application/json', origin },
  body: JSON.stringify({ username: process.env.EQB_WALK_USERNAME || 'agent-cloud', password: cloudSecret('EQBANK_AGENT_CLOUD_PASSWORD') }) })
const user = await login.json().catch(() => null)
if (!login.ok || (user?.user?.accountKind !== 'import_agent' && user?.user?.role !== 'owner')) fail(`登录失败：${login.status}`)
const cookie = login.headers.getSetCookie().map(value => /^eqb_session=([^;]+)/.exec(value)?.[1]).find(Boolean)
if (!cookie) fail('登录没有返回会话')

const url = `${origin}/api/import-agent-reviews/papers/${encodeURIComponent(paperId)}/pdf-upgrade-pack`
const headers = { cookie: `eqb_session=${cookie}`, origin, 'x-eqb-csrf': 'owner-review', 'content-type': 'application/json' }
if (download) {
  const response = await fetch(`${url}?edition=${edition}`, { headers })
  if (!response.ok) fail(`下载失败：${response.status} ${await response.text()}`)
  writeFileSync(outFile, Buffer.from(await response.arrayBuffer()))
  console.log(JSON.stringify({ status: response.status, edition, pages: Number(response.headers.get('x-eqb-pagination-pages')),
    publicationDigest: response.headers.get('x-eqb-publication-digest'), outFile }))
  process.exit(0)
}
// The server acts on whatever version is online, so the version is read again right before each request.
const requireRevision = async () => {
  if (!revision) return
  const response = await fetch(url, { headers })
  const online = (await response.json().catch(() => null))?.source?.revisionId
  if (!response.ok || !online) fail(`查不到线上是哪一版：HTTP ${response.status}`)
  if (online !== revision) fail(`线上已经换成别的版本（${online}），没有动它`, PACK_EXIT.moved)
}
const post = () => fetchThroughDeploy(async () => (await requireRevision(), fetch(url, { method: 'POST', headers, signal: AbortSignal.timeout(15 * 60_000),
  body: JSON.stringify(flag === '--dry-run' ? { dryRun: true } : flag ? { status: flag === '--disable' ? 'disabled' : 'active' } : { acceptMorePages }) })))
const read = async () => {
  const response = await fetch(url, { headers })
  return { response, body: await response.json().catch(() => null) }
}
const { response, body } = flag === '--status' ? await read() : await postPack(post).catch(error => fail(`和服务器的连接断了，不知道做没做成：${error.cause?.message ?? error.message}`, PACK_EXIT.lost))
console.log(JSON.stringify({ status: response.status, ...body }, null, 2))
// Still busy: 75 (try again later), distinct from a real failure.
if (isPackBusy(response, body)) process.exit(PACK_EXIT.busy)
if (body?.code === 'PDF_UPGRADE_PACK_NOT_FOUND') process.exit(PACK_EXIT.none)
if (!response.ok) process.exit(1)
