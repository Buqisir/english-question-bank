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
//   Exit 75: the server stayed short of memory for 3 tries (60 s apart); nothing was built, run again later.
//   node scripts/import-pipeline/pdf-upgrade-pack.mjs <paperId> --download <edition> <out.pdf>
//     # read only; works with the switch off and for a disabled pack (for checking)
//
// Env: EQB_ORIGIN (default https://eqbank.cc), EQB_WALK_USERNAME (default
// agent-cloud; an import_agent or Owner account), EQBANK_AGENT_CLOUD_PASSWORD.
// Building works with EQB_BLOCK_PDF_PRODUCTS off; serving needs it on.
import { cloudSecret } from '../lib/cloudEnv.mjs'
import { fetchThroughDeploy } from '../lib/serverYielding.mjs'
import { writeFileSync } from 'node:fs'

const [paperId, flag, edition, outFile] = process.argv.slice(2)
const origin = process.env.EQB_ORIGIN || 'https://eqbank.cc'
const fail = message => { console.error(message); process.exit(1) }
const download = flag === '--download'
if (!/^paper-[a-z0-9._-]+$/.test(paperId || '') || ![undefined, '--status', '--disable', '--enable', '--download', '--dry-run'].includes(flag)
  || (download && (!['noListening8', 'listening8', 'listeningComfort'].includes(edition) || !outFile))) {
  fail('用法：pdf-upgrade-pack.mjs <paperId> [--status|--disable|--enable|--dry-run|--download <noListening8|listening8|listeningComfort> <out.pdf>]')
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
// BUB-542: the server refuses a build with 503 PDF_UPGRADE_PACK_MEMORY_BUSY before it
// starts anything, so waiting and posting again is safe (3 tries, 60 s apart).
const post = () => fetchThroughDeploy(() => fetch(url, { method: 'POST', headers, signal: AbortSignal.timeout(15 * 60_000),
  body: JSON.stringify(flag === '--dry-run' ? { dryRun: true } : flag ? { status: flag === '--disable' ? 'disabled' : 'active' } : {}) }))
let response, body
for (let attempt = 1; ; attempt++) {
  response = flag === '--status' ? await fetch(url, { headers }) : await post()
  body = await response.json().catch(() => null)
  if (response.status !== 503 || body?.code !== 'PDF_UPGRADE_PACK_MEMORY_BUSY' || attempt >= 3) break
  console.error(`服务器内存紧张，60 秒后再试（第 ${attempt + 1}/3 次）`)
  await new Promise(resolve => setTimeout(resolve, 60_000))
}
console.log(JSON.stringify({ status: response.status, ...body }, null, 2))
// Still busy after 3 tries: 75 (try again later), distinct from a real failure.
if (response.status === 503 && body?.code === 'PDF_UPGRADE_PACK_MEMORY_BUSY') process.exit(75)
if (!response.ok) process.exit(1)
