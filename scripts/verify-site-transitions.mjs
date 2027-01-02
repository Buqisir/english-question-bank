#!/usr/bin/env node
// verify-resource: browser-render
// 全站过渡一期（BUB-499「让全站换页不空白不跳」）的逐帧检查。原来是 Fable 规划线程的测量台
// （/mnt/project-files/site-transitions/rig/），这里收成仓库检查：真构建（vite build + preview）、真 API、
// 本地造的样例库；懒加载的页面块人为慢 700ms（模拟慢手机 / 慢网），每一帧（rAF）记下要看的元素的位置。
//
// 查的事（电脑 1440×900 和手机 iPhone 13 各一遍，Chromium）：
//  1. 首页 → 个人空间（第一次，页面块要现下）：顶栏每一帧都在、位置大小一帧不变；100ms 内旧页有回应（压暗）；
//     最后真的到了个人空间。
//  2. 个人空间 → 獭獭词典：顶栏每一帧不动。
//  3. 首页 → 整卷（第一次）：顶栏每一帧都在（整卷页顶栏通栏，宽度会变，这是 D3 定的例外）；100ms 内有回应。
//  4. 首页 → 浏览全部：100ms 内有回应。
//  5. 浏览页点筛选胶囊：第一张卷行、列表的上沿不动。
//  5b. 特色分类第二排（BUB-570）：选「模拟」出现，点开一类、点到城市、逐层退回、换到「真题」，卷行和列表上沿都不动，筛选结果对；
//      1024、900、820 宽也不折行，右缘淡出；竖线每一步都看得见；悬停灰底贴着鼠标下的胶囊（电脑）；只带 f.series 的链接看得见条件，搜索后列在结果上方、能去掉。
//  6. 首页展开卷行：被点的那一行不动，页面不自己滚。
//  7. 连点：点「个人空间」后马上点「獭獭词典」，只算最后一下，停在词典。
//  8. 后退：首页滚下去，开整卷，再后退，回到原来的滚动位置。
//  9. 新页的壳出来以后后退：壳马上撤掉、停在首页；换页结束后薄纱和光标都撤掉。
//  9b. 浏览 → 整卷冷开：壳的等待点之后直接是整卷灰块或纸，中间没有空帧（最多 1 帧）。
// 二期第一批（BUB-500「让卷行展开和讲评栏开合不跳」，浏览页把题库乘成 10 套卷）：
// 10. 展开卷行：被点的行每一帧不动；下面一行连续走（最快一帧不超过全程 15%）；任何一帧折叠块露出的下沿都不压到下一行；
//     落定后不再动；页面不自己滚。
// 11. 收起：同上，比展开先落定（快一档）；展开、收起后移到下面一行，悬停灰底罩在那一行上（电脑）。
// 12. 展开到一半再点：从当前位置收回，下一行没有一帧跳（一帧不超过折叠块高度的 15%）。
// 13. 开着一行再点另一行（一收一开）：被点的行不动或连续走，任何一帧收起的内容不压到下面的行。
// 14. 键盘开合（Enter）：不走位，直接到。
// 15. 整卷讲评栏开合（只电脑 1470×801，≥1440 停靠）：纸和讲评栏同一帧起步；题组操作条淡出；合上时一起回去、走完才卸；
//     卷子中段开合时正在读的那段纵向不动、窗口不滚。
// 16. 草稿卷左栏重排（共享走位钩子，只跑一遍）：挪动的行从原处连续走到新位置（真帧跟着动画走，步长在拨时间里量），在「移动」档的时长内落定；当前格的底板跟着那一行走。
// 17. 折叠块页内查找：收着时 hidden=until-found、不占地方；搜中直接展开不演；再收起回到 until-found（只 Chromium）。
// 15b. 讲评栏换题（只电脑）：点卷面另一道题 100ms 内有回应；讲解区旧的淡出、新的淡入（共享 ContentSwap），落定后替身卸掉。
// 18. 常显滚动条（不藏滚动条的 Chromium 1470×801）：先留好槽；首页展开收起卷行、首页 → 浏览全部时顶栏/正文/右下浮件横向不动；讲评栏同步。
// 19. 共享 Dialog 锁滚动（常显滚动条）：短页/长页开关对话框，背后每帧不动、滚轮翻页键滚不动背后、对话框正文能滚、关后位置不变。
// 三期（BUB-505「让手机上的面板开合不跳」，iPhone 13 尺寸，Chromium 和 WebKit 各一遍）：
// 20. 整卷页开讲评（底部停靠面板）：面板从底边连续升起（真帧跟着动画走，步长在拨时间里量，第一帧露出 ≤ 全程 40%）；题组条和面板同一帧起步淡出；
//     卷子中段打开，正在读的那段纵向不动、窗口不滚；合上后题组条淡回来。
// 21. 草稿卷手机（真 DraftPhoneTabs / DraftPhoneGroupSheet，合成页）：点结构行升起操作面板，同上连续；
//     底部标签换内容：高亮当场换，新面板淡入（不硬切、不横移），标签栏一帧不动；连点只认最后一次。
// 22. 升到一半按住把手往下拖：面板从当前位置跟手，不跳回、不先蹦到定好的位置。
// 23. 减少动态效果：面板不升起（位置一帧到），只淡入。
// 30. 草稿卷换缩放档（BUB-508，常显滚动条 1470×801，A4/A3；减少动态效果；手机 390 双击）：第一帧起步、最快一帧 ≤ 全程 15%、单调；
//     定点每帧 ≤ 1px；落定后不动、落定画面和 300ms 后逐像素相同；视图条/页轨/操作带/两边面板/底部标签每帧不动；来回滚动回原处；
//     连点 + 落最后一档；半路滚轮马上落定；键盘一帧到；新露出的页随纸淡入。只跑这组：SITE_TRANSITIONS_ONLY=draft-zoom。
// 帧间隔只打印不判（CI 机器忙闲不定）；4× 降速下的帧长在交付记录里手测。所以「最快一帧」的上限随帧长放宽（steepestStep），
// 「100ms 内有回应」最多量 3 次取达标的一次（quickest），都没达标再看帧数和主线程开销（respondsFast），
// 分清是机器忙还是页面变慢；讲评栏打开空闲时就贴着 100ms，开销上限单独给；「出来了」只等结果、不限时长。
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { PAPER_SERIES } from '../shared/paper-series/paperSeries.mjs'
import { rebuildGroupOwnershipFixture } from './lib/groupOwnershipFixture.mjs'
import { checkDataRoots } from './lib/checkDataRoots.mjs'
import { seedBankDatabaseWithConfirmedCanonicalGroups } from '../test-fixtures/paper-canonical/confirmedBankFixture.mjs'

const rootDir = fileURLToPath(new URL('..', import.meta.url))
const { chromium, webkit, devices } = createRequire(new URL('../app/package.json', import.meta.url))('playwright')
const CHUNK_DELAY = 700
// 本地只跑三期手机面板这一组：SITE_TRANSITIONS_ONLY=phone-sheets（CI 不设，全跑）。
const ONLY_PHONE_SHEETS = process.env.SITE_TRANSITIONS_ONLY === 'phone-sheets'
const USERNAME = 'transitions'
const PASSWORD = 'Only-for-local-transitions-499'

const tempRoot = mkdtempSync(path.join(tmpdir(), 'eqb-site-transitions-'))
const children = []
process.once('exit', () => {
  for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
  rmSync(tempRoot, { recursive: true, force: true })
})

let passed = 0
let failed = 0
function check(name, condition, details = '') {
  if (condition) { passed += 1; console.log(`PASS ${name}`) } else { failed += 1; console.error(`FAIL ${name}${details ? `\n  ${details}` : ''}`) }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)) })
  })
}

async function waitForHttp(url) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    try { if ((await fetch(url)).ok) return } catch {}
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

function seed() {
  const dbPath = path.join(tempRoot, 'question-bank.sqlite')
  const assets = path.join(tempRoot, 'paper-assets')
  mkdirSync(assets)
  const fixture = seedBankDatabaseWithConfirmedCanonicalGroups(dbPath, assets)
  const { paperId } = fixture.sourcePublication
  const corpus = path.join(rootDir, 'test-fixtures/paper-canonical/publications/ticket-32-remaining-v1/store')
  const source = new DatabaseSync(path.join(corpus, 'publication.sqlite'), { readOnly: true })
  const bank = new DatabaseSync(dbPath)
  try {
    const ready = source.prepare('SELECT * FROM canonical_paper_publications WHERE paper_id = ? AND is_current = 1').get(paperId)
    const from = path.join(corpus, paperId, 'versions', ready.version_name)
    const to = path.join(assets, paperId, 'versions', ready.version_name)
    cpSync(from, to, { recursive: true })
    cpSync(path.join(from, 'paper-asset.json'), path.join(to, 'canonical/source-asset.bin'))
    cpSync(path.join(rootDir, 'test-fixtures/retired-paper-assets', paperId, 'latest/paper-asset.json'), path.join(to, 'paper-asset.json'))
    cpSync(path.join(corpus, paperId, 'latest'), path.join(assets, paperId, 'latest'), { recursive: true, force: true })
    bank.prepare('DELETE FROM canonical_paper_publications WHERE paper_id = ?').run(paperId)
    bank.prepare(`INSERT INTO canonical_paper_publications (paper_id, version_name, source_asset_version, publication_digest, is_current, created_at)
      VALUES (?, ?, ?, ?, 1, ?)`).run(paperId, ready.version_name, ready.source_asset_version, ready.publication_digest, ready.created_at)
    if (!rebuildGroupOwnershipFixture(bank, assets).ready) throw new Error('group ownership fixture not ready')
  } finally {
    bank.close()
    source.close()
  }
  return { dbPath, assets }
}

// ---- 逐帧记录：arm() 装一个 rAF 采样器，动作之后 collect() 取回每一帧各元素的矩形和透明度。----
async function arm(page, tracks) {
  await page.evaluate((tracks) => {
    const P = (window.__transitionProbe = { frames: [], inputAt: null, clickAt: null, stop: false })
    addEventListener('click', (event) => { P.clickAt ??= event.timeStamp }, { capture: true, once: true })
    for (const type of ['pointerdown', 'keydown', 'touchstart']) {
      addEventListener(type, () => { if (P.inputAt == null) P.inputAt = performance.now() }, { capture: true, once: true })
    }
    const snap = (ft) => {
      if (P.stop) return
      const o = {}
      for (const [name, selector] of Object.entries(tracks)) {
        const el = document.querySelector(selector)
        if (!el) { o[name] = null; continue }
        const r = el.getBoundingClientRect()
        const cs = getComputedStyle(el)
        o[name] = { x: Math.round(r.x * 10) / 10, y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), op: Math.round(Number(cs.opacity) * 10000) / 10000 }
      }
      // 换页在等时旧页上盖的薄纱（pageShell.css 的 html::after）：它变得不透明就算有回应。
      const veil = Number(getComputedStyle(document.documentElement, '::after').opacity) || 0
      P.frames.push({ t: performance.now(), ft, sy: Math.round(scrollY), veil, o })
      requestAnimationFrame(snap)
    }
    requestAnimationFrame(snap)
  }, tracks)
  await page.waitForTimeout(120)
}

async function collect(page, ms) {
  await page.waitForTimeout(ms)
  const P = await page.evaluate(() => { const P = window.__transitionProbe; P.stop = true; return { frames: P.frames, inputAt: P.inputAt, clickAt: P.clickAt } })
  const t0 = P.inputAt ?? P.frames[0].t
  const base = P.frames.filter(f => f.t <= t0).at(-1) ?? P.frames[0]
  const after = P.frames.filter(f => f.t > t0).map(f => ({ ...f, t: Math.round(f.t - t0) }))
  let maxGap = 0
  for (let i = 1; i < after.length; i += 1) maxGap = Math.max(maxGap, after[i].t - after[i - 1].t)
  return { base, after, maxGap, clickAt: P.clickAt === null ? 0 : P.clickAt - t0 }
}

// 连续走 = 每一帧走的都不超过全程（whole）的 15%。机器忙时会掉帧，两帧之间本来就该走得更远（12-15、12-19、12-20
// 三次误红，一帧走了 16%–43%），所以长帧按每 16.7ms 8% 放宽（最快的曲线每 16.7ms 走约 7.2%），最多放到 45%。
const FRAME_MS = 1000 / 60
function steepestStep(points, whole = Math.abs(points.at(-1).v - points[0].v)) {
  let worst = { step: 0, whole: Math.round(whole * 10) / 10, frames: 0, limit: 0.15, over: 0 }
  for (let i = 1; i < points.length; i += 1) {
    const step = Math.abs(points[i].v - points[i - 1].v)
    const frames = Math.round((points[i].ft - points[i - 1].ft) / FRAME_MS * 10) / 10
    const limit = Math.min(0.45, Math.max(0.15, 0.08 * frames))
    const over = step / (whole * limit)
    if (over > worst.over) worst = { ...worst, step: Math.round(step * 10) / 10, frames, limit, over }
  }
  return { ...worst, smooth: worst.over <= 1 }
}
// 同一帧起步；机器忙时允许差一帧，但那一帧不能长（多出来的时间是纸先走、讲评栏在后面等）。
function startsTogether(run, a, b) {
  return a >= 0 && b >= 0 && Math.abs(a - b) <= 1 && Math.abs(run.after[a].ft - run.after[b].ft) <= 34
}
// 「100ms 内有回应」最多量 3 次，有一次做到就算：机器忙会让某一次慢几十毫秒（12-16、12-16、12-19 三次误红，
// 101–136ms），产品真的慢则次次都慢。每次都要从同一个起点重来。
async function quickest(name, measure) {
  const tries = []
  const runs = []
  const seen = []
  let last
  for (let i = 0; i < 3; i += 1) {
    last = await measure(i)
    tries.push(last.respond)
    runs.push(last.run)
    if (last.cost !== undefined) seen.push(last.frames === undefined ? responseOf(last.run, last.respond, last.cost) : { ms: last.respond, frames: last.frames, cost: last.cost })
    if (last.respond !== null && last.respond < 100) break
  }
  const shown = tries.map(t => `${t}ms`).join('、')
  if (tries.length > 1) console.log(`  重量过：${name} ${shown}`)
  if (seen.length) console.log(`  ${name} ${showTries(seen)}`)
  return { ...last, runs, tries: seen.length ? showTries(seen) : shown, seen }
}

// 主线程的 CPU 时间（不是钟表时间）：别的进程占着机器时不涨，页面自己多算了才涨。除以同一页里一段固定计算的
// CPU 时间，抵掉机器本身的快慢。
async function mainThreadCpu(page) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable', { timeDomain: 'threadTicks' })
  const read = async () => (await cdp.send('Performance.getMetrics')).metrics.find(m => m.name === 'TaskDuration').value
  const calibrate = async () => {
    let unit = Infinity
    for (let i = 0; i < 3; i += 1) {
      const from = await read()
      await page.evaluate(() => {
        let n = 0
        for (let r = 0; r < 60; r += 1) {
          const list = Array.from({ length: 4000 }, (_, i) => ({ k: (i * 7919) % 4001, s: 'x' + i }))
          list.sort((a, b) => a.k - b.k)
          n += JSON.stringify(list).length
        }
        return n
      })
      unit = Math.min(unit, await read() - from)
    }
    return unit
  }
  let unit = null
  // 固定计算放到采样之后再量：放在点之前会给页面多留一段空闲（预取、预热），第一次点就显得比真实的快。
  const cost = async (spent) => Math.round(spent / (unit ??= await calibrate()) * 100) / 100
  return { page, read, cost }
}

// 做一个动作，量它花的主线程时间；量到动作之后再过 RESPOND_FRAMES 帧，点击返回后才跑的 effect、下一帧里的计算也算进来。
// 采样结束后用 cpu.cost(spent) 换成「固定计算的几倍」。
async function spend(cpu, action) {
  const from = await cpu.read()
  const result = await action()
  await cpu.page.evaluate(async (frames) => { for (let i = 0; i < frames; i += 1) await new Promise(requestAnimationFrame) }, RESPOND_FRAMES)
  return { result, spent: await cpu.read() - from }
}
// 「100ms 内有回应」的判法：有一次不到 100ms 就算；都超了，再看两样不随机器快慢变的——点下去后第几帧有回应
// （多等定时器、请求会多出帧）、点那一下的主线程开销（页面自己多算会变大）。都没变大是机器忙，不红；但到 RESPOND_MAX_MS 还没回应照样红（画得慢、同步等东西不涨主线程开销）。
// tries 每项 { ms, frames, cost }。开销上限默认 1.7：换缩放档、首页三处、换题平时和满载时中位最大 1.3，点击后下一帧多算 90ms 时中位最小 2.1（12-23 在 4 核容器上量）。
const RESPOND_FRAMES = 5
const RESPOND_MAX_MS = 250
const RESPOND_COST = 1.7
function respondsFast(tries, costLimit = RESPOND_COST) {
  const seen = tries.filter(t => t.ms !== null && Number.isFinite(t.ms))
  if (seen.some(t => t.ms < 100)) return true
  const cost = tries.map(t => t.cost).sort((a, b) => a - b)[Math.floor(tries.length / 2)]
  return cost <= costLimit && seen.some(t => t.frames <= RESPOND_FRAMES && t.ms < RESPOND_MAX_MS)
}
// 开讲评栏要重画整卷，开销上限另给。平时和满载 / 点击后下一帧多算 90ms：电脑中位最大 4.4 / 最小 5.6，手机最大 3.0 / 最小 3.6。
// 手机上限 12-28 从 3.3 放到 4.5（BUB-739）：讲评改从卡片开，一下就到半屏、排出这一组的讲评，不再是只露一行。同一台机器、同一套动作各量五次：
// 顶栏改之前 5.71 5.52 5.70 6.42 5.06（减少动态效果 5.01 6.19 3.95 4.83 4.70），改之后 4.22 4.08 4.48 4.12 4.20（3.28 3.34 3.48 3.49 3.14），没有变慢。
const LECTURE_COST = { desk: 5, phone: 4.5 }
const showTries = (tries) => tries.map(t => `${t.ms}ms 第 ${t.frames} 帧 开销 ${t.cost}`).join('、')
// arm / collect 的一次记录：回应那一帧是点击落到页面后的第几帧。
const responseOf = (run, ms, cost) => ({ ms, frames: run.after.filter(f => f.t > run.clickAt && f.t <= ms).length, cost })

const same = (a, b, keys = ['x', 'y', 'w', 'h']) => Boolean(a && b) && keys.every(k => a[k] === b[k])
// 顶栏「不动」= 一直在、左上角和宽度不变。高度不比：新页顶栏的内容本来就不同（返回键文字、页名），
// 窄手机上换了字体会折成两行（CI 的 Chromium 字形比本机宽，个人空间 → 词典 48 → 84，main 4f7e4312 红灯），那是页面自己的顶栏，不是换页的跳动。
const sameTopbar = (a, b) => same(a, b, ['x', 'y', 'w'])
// 有回应：旧页上的薄纱开始变不透明，或者正文本身变了（同一块里的切换直接换内容）。
const firstResponse = (run, name) => run.after.find(f => f.veil > 0 || JSON.stringify(f.o[name]) !== JSON.stringify(run.base.o[name]))?.t ?? null
const describe = (run, name) => run.after.filter((f, i, all) => i === 0 || JSON.stringify(f.o[name]) !== JSON.stringify(all[i - 1].o[name]))
  .slice(0, 6).map(f => `${f.t}ms ${JSON.stringify(f.o[name])}`).join(' | ')


// ---- 二期：卷行逐帧。每一帧记下每张卷行的上沿、每个折叠块露出来的下沿（外层的下沿减去 clip-path 裁掉的部分）。----
async function armRows(page) {
  await page.evaluate(() => {
    const P = (window.__rowProbe = { frames: [], inputAt: null, stop: false })
    for (const type of ['pointerdown', 'keydown']) {
      addEventListener(type, () => { if (P.inputAt == null) P.inputAt = performance.now() }, { capture: true, once: true })
    }
    const snap = (ft) => {
      if (P.stop) return
      const rows = [...document.querySelectorAll('[data-paper-row-key]')].map((row) => {
        const head = row.querySelector('.concierge-paper-row-head').getBoundingClientRect()
        const fold = row.querySelector('.eqb-fold')
        let visibleBottom = null
        if (fold && !fold.hidden) {
          const box = fold.getBoundingClientRect()
          const clip = /^inset\(([^)]*)\)/.exec(getComputedStyle(fold).clipPath)
          const parts = clip ? clip[1].trim().split(/\s+/).map(Number.parseFloat) : []
          const inset = clip ? (parts.length >= 3 ? parts[2] : parts[0]) : 0
          visibleBottom = box.bottom - Math.min(inset, box.height)
        }
        return { key: row.dataset.paperRowKey, top: head.top, visibleBottom }
      })
      P.frames.push({ t: performance.now(), ft, sy: scrollY, rows })
      requestAnimationFrame(snap)
    }
    requestAnimationFrame(snap)
  })
  await page.waitForTimeout(120)
}

async function collectRows(page, ms) {
  await page.waitForTimeout(ms)
  const P = await page.evaluate(() => { const P = window.__rowProbe; P.stop = true; return { frames: P.frames, inputAt: P.inputAt } })
  const t0 = P.inputAt ?? P.frames[0].t
  const base = P.frames.filter(f => f.t <= t0).at(-1) ?? P.frames[0]
  const after = P.frames.filter(f => f.t > t0).map(f => ({ ...f, t: Math.round(f.t - t0) }))
  const top = (frame, key) => frame.rows.find(r => r.key === key)?.top
  const series = (key) => [base, ...after].map(f => top(f, key)).filter(v => v !== undefined)
  const steepest = (key, whole) => {
    const s = [base, ...after].map(f => ({ v: top(f, key), ft: f.ft })).filter(p => p.v !== undefined)
    const total = Math.abs(s.at(-1).v - s[0].v)
    // 全程不到 8px 的不算走位。
    return { total, ...(total < 8 && whole === undefined ? { smooth: true } : steepestStep(s, whole)) }
  }
  // 折叠块露出来的下沿压过下一张卷行上沿的帧（容 1px 取整）。
  const overlaps = after.filter(f => f.rows.some((row, i) => row.visibleBottom !== null && f.rows[i + 1] && row.visibleBottom > f.rows[i + 1].top + 1))
  const final = JSON.stringify(after.at(-1)?.rows)
  const settledAt = after.findIndex((f, i) => after.slice(i).every(g => JSON.stringify(g.rows) === final))
  return { base, after, series, steepest, overlaps, settledAt: settledAt < 0 ? null : after[settledAt].t, top }
}

// 浏览页的卷行列表乘成 n 套卷（只在本检查里，路由层改返回）。
async function multiplyPapers(ctx, n) {
  await ctx.route('**/api/question-groups*', async (route) => {
    const response = await route.fetch()
    const body = await response.json()
    const groups = []
    for (let copy = 0; copy < n; copy += 1) {
      for (const group of body.questionGroups) {
        groups.push(copy === 0 ? group : { ...group, id: `${group.id}-copy${copy}`, paperName: `${group.paperName} 第${copy}套`,
          year: group.year - (copy % 4), source: `${group.source} 第${copy}套`, canonicalPaperId: null })
      }
    }
    await route.fulfill({ response, json: { ...body, questionGroups: groups } })
  })
}

// 每个特色系列造一套模拟卷，另加一套真题（只在本检查里，路由层改返回）。
async function seriesPapers(page) {
  await page.route('**/api/question-groups*', async (route) => {
    const response = await route.fetch()
    const body = await response.json()
    const template = body.questionGroups[0]
    const paper = (id, name, sourceType) => ({ ...template, id: `series-${id}`, canonicalPaperId: id, paperName: name, source: name, sourceType, year: 2026, month: 3 })
    const mocks = PAPER_SERIES.flatMap(series => (series.children ?? [series]).map(leaf => paper(leaf.paperIds[0], `${leaf.label}高三模拟`, 'mock_exam')))
    await route.fulfill({ response, json: { ...body, questionGroups: [...mocks, paper('paper-series-real', '真题一套', 'real_exam')] } })
  })
}

// 16. 草稿卷左栏重排：共享走位钩子（useFlipRows = shared-ui/useFlipItems）。不用起整个草稿卷：开一个 vite 开发服，
// 挂一个只有左栏行和当前格底板的小页面（类名和草稿卷一样，带草稿卷的 CSS），量挪动那一行每一帧的位置。
async function checkDraftRail(browser) {
  const { createServer: createVite } = await import('../app/node_modules/vite/dist/node/index.js')
  const vite = await createVite({
    root: path.join(rootDir, 'app'), logLevel: 'error', server: { port: 0, host: '127.0.0.1' },
    plugins: [{
      name: 'site-transitions-rail', enforce: 'pre',
      configureServer(server) {
        // 17. 折叠块的页内查找：一段收着的 FoldSection，下面一段正文。
        server.middlewares.use('/site-transitions-fold', async (req, res, next) => {
          if (req.url.includes('?')) return next()
          res.setHeader('content-type', 'text/html')
          res.end(await server.transformIndexHtml('/site-transitions-fold', `<div id="root"></div><script type="module">
            import React from 'react';
            import { createRoot } from 'react-dom/client';
            import '/src/shared-ui/motion.css';
            import { FoldSection } from '/src/shared-ui/FoldSection.tsx';
            const h = React.createElement;
            createRoot(document.getElementById('root')).render(h('div', { style: { width: 480 } },
              h('div', { style: { height: 900 } }, 'top'),
              h(FoldSection, { summary: '讲评要点', bodyClassName: 'fold-body' }, h('p', { style: { margin: 0, padding: '12px 0' } }, 'The quietharbour clue sits here.')),
              h('p', null, 'Below the fold.')));
          </script>`))
        })
        // 19. 共享 Dialog 锁滚动：固定顶栏 + 固定浮件 + 正文，#short 不满一屏、#long 长页；对话框正文很长，自己能滚。
        server.middlewares.use('/site-transitions-dialog', async (req, res, next) => {
          if (req.url.includes('?')) return next()
          res.setHeader('content-type', 'text/html')
          res.end(await server.transformIndexHtml('/site-transitions-dialog', `<div id="root"></div><script type="module">
            import React, { useState } from 'react';
            import { createRoot } from 'react-dom/client';
            import '/src/index.css';
            import '/src/shared-ui/motion.css';
            import { Dialog } from '/src/shared-ui/Dialog.tsx';
            const h = React.createElement;
            function Page() {
              const [open, setOpen] = useState(false);
              window.__dialog = setOpen;
              const long = location.hash === '#long';
              return h('div', null,
                h('header', { className: 'probe-topbar', style: { position: 'sticky', top: 0, height: 48, background: '#eef' } }, 'topbar'),
                h('main', { className: 'probe-main', style: { maxWidth: 800, margin: '0 auto', height: long ? 3000 : 300, background: '#fff' } }, 'main'),
                h('button', { className: 'probe-chip', style: { position: 'fixed', right: 24, bottom: 24 } }, 'chip'),
                h(Dialog, { open, onClose: () => setOpen(false), title: '对话框', cancel: { label: '取消' } },
                  h('input', { className: 'probe-dialog-input', 'aria-label': 'probe' }), h('div', { className: 'probe-dialog-long', style: { height: 2000 } }, 'long body')));
            }
            createRoot(document.getElementById('root')).render(h(Page));
          </script>`))
        })
        // 21–23. 草稿卷手机：真 DraftPhoneTabs（共享 BottomTabs）和真 DraftPhoneGroupSheet（共享 DockedSheet），三个面板照草稿卷的挂法。
        server.middlewares.use('/site-transitions-phone-sheet', async (req, res, next) => {
          if (req.url.includes('?')) return next()
          res.setHeader('content-type', 'text/html')
          res.end(await server.transformIndexHtml('/site-transitions-phone-sheet', `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><div id="root"></div><script type="module">
            import React, { useState } from 'react';
            import { createRoot } from 'react-dom/client';
            import { flushSync } from 'react-dom';
            import '/src/index.css';
            import '/src/shared-ui/motion.css';
            import { DraftPhoneTabs, DraftPhoneGroupSheet, DRAFT_PHONE_PANEL_ID } from '/src/features/draft-paper/DraftPaperMobile.tsx';
            import { DockedSheet } from '/src/shared-ui/DockedSheet.tsx';
            const h = React.createElement;
            function Page() {
              const [tab, setTab] = useState('structure');
              const [selected, setSelected] = useState(false);
              const [item, setItem] = useState('阅读 A');
              const [swap, setSwap] = useState(false);
              const [snap, setSnap] = useState('full');
              // 真点击是当场提交的；脚本里直接改状态要等下一个任务，偶尔晚过第一帧，量到旧面板就误红。所以都用 flushSync。
              const now = (change) => (value) => flushSync(() => change(value));
              window.__select = now(setSelected);
              window.__item = now(setItem);
              window.__snap = now(setSnap);
              // 照草稿卷「换篇」：同一次提交里卸掉操作面板、挂上换篇面板（全屏档）。
              window.__swap = now((on) => { setSwap(on); if (on) { setSelected(false); setSnap('full') } });
              // 照草稿卷关换篇：同一次提交里卸掉换篇面板、挂回操作面板。
              window.__unswap = now(() => { setSwap(false); setSelected(true) });
              const rows = Array.from({ length: 12 }, (_, i) => h('div', { key: i, style: { height: 56, borderBottom: '1px solid #ddd' } }, '第 ' + (i + 1) + ' 组'));
              return h('div', null,
                tab === 'structure' && h('section', { id: DRAFT_PHONE_PANEL_ID.structure, role: 'tabpanel' }, rows),
                h('section', { id: DRAFT_PHONE_PANEL_ID.paper, role: 'tabpanel', style: { display: tab === 'paper' ? 'block' : 'none', height: 600, background: '#f4f1ea' } }, '卷面'),
                tab === 'settings' && h('section', { id: DRAFT_PHONE_PANEL_ID.settings, role: 'tabpanel', style: { height: 300 } }, '设置'),
                selected && h(DraftPhoneGroupSheet, { key: 'phone-group-sheet', title: item, meta: '第 2 页', groupId: 'g', onDismiss: () => setSelected(false),
                  actions: [{ key: 'up', label: '上移', onClick() {} }, { key: 'down', label: '下移', onClick() {} }, { key: 'remove', label: '移除', onClick() {}, tone: 'danger' }] }),
                swap && h(DockedSheet, { label: '换篇', snap, onSnapChange: setSnap, onDismiss: () => setSwap(false), peek: h('p', null, '换篇 · 阅读 A') },
                  h('div', { style: { height: 900, background: '#eef' } }, '候选')),
                h(DraftPhoneTabs, { value: tab, onChange: setTab }));
            }
            createRoot(document.getElementById('root')).render(h(Page));
          </script>`))
        })
        server.middlewares.use('/site-transitions-rail', async (req, res, next) => {
          if (req.url.includes('?')) return next()
          res.setHeader('content-type', 'text/html')
          res.end(await server.transformIndexHtml('/site-transitions-rail', `<div id="root"></div><script type="module">
            import React, { useState } from 'react';
            import { createRoot } from 'react-dom/client';
            import '/src/shared-ui/motion.css';
            import '/src/features/draft-paper/DraftPaperWorkbench.css';
            import { useFlipRows } from '/src/features/draft-paper/useFlipRows.ts';
            const h = React.createElement;
            function Rail() {
              const [items, setItems] = useState(['a', 'b', 'c', 'd', 'e', 'f']);
              const flip = useFlipRows(items, { itemSelector: '.draft-paper-rail-item', keyAttribute: 'data-flip-key',
                leaderSelector: '[aria-current="location"]', followerSelector: '.draft-paper-rail-current' });
              window.__move = (from, to) => { flip.arm(); setItems((list) => { const next = [...list]; const [x] = next.splice(from, 1); next.splice(to, 0, x); return next; }); };
              return h('div', { style: { position: 'relative', width: 280 } },
                h('div', { className: 'draft-paper-rail-current', style: { position: 'absolute', left: 0, right: 0, height: 40, transform: 'translateY(' + items.indexOf('b') * 40 + 'px)' } }),
                h('ul', { ref: flip.containerRef, style: { listStyle: 'none', margin: 0, padding: 0, position: 'relative' } },
                  items.map((id) => h('li', { key: id, className: 'draft-paper-rail-item', 'data-flip-key': id, 'aria-current': id === 'b' ? 'location' : undefined, style: { height: 40 } }, id))));
            }
            createRoot(document.getElementById('root')).render(h(Rail));
          </script>`))
        })
      },
    }],
  })
  await vite.listen()
  try {
    if (ONLY_PHONE_SHEETS) {
      for (const engine of ['chromium', 'webkit']) await checkPhoneDraftSheet(`http://127.0.0.1:${vite.httpServer.address().port}`, engine)
      return
    }
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
    await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}/site-transitions-rail`)
    await page.locator('[data-flip-key="f"]').waitFor()
    await page.waitForTimeout(300)
    const travelMs = await page.evaluate(() => Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--motion-travel')))
    const frames = await page.evaluate(() => new Promise((resolve) => {
      const out = []
      const t0 = performance.now()
      const snap = () => {
        const row = document.querySelector('[data-flip-key="b"]')
        const b = row.getBoundingClientRect().top
        const anim = row.getAnimations().find(a => a.id === 'eqb-flip')
        const p = anim?.effect.getComputedTiming().progress ?? null
        const left = anim?.startTime == null ? null : anim.startTime + anim.effect.getComputedTiming().endTime - document.timeline.currentTime
        const plate = document.querySelector('.draft-paper-rail-current').getBoundingClientRect().top
        out.push({ t: performance.now() - t0, b, plate, at: document.timeline.currentTime, o: { row: { y: b, p, left } } })
        if (performance.now() - t0 < 600) requestAnimationFrame(snap)
        else resolve(out)
      }
      window.__move(1, 5)
      requestAnimationFrame(snap)
    }))
    // b 原来是第二行：页面 8px 边距 + 一行 40px。
    const from = 48
    const settled = frames.find((f, i) => frames.slice(i).every(g => Math.abs(g.b - frames.at(-1).b) < 0.5))?.t ?? Infinity
    checkFollows(name => name, '草稿卷左栏重排：挪动的行从原处走到新位置', { frames }, 'row', from)
    checkSteps('草稿卷左栏重排拨时间：挪动的行', await seekSample(page, 'window.__move(5, 1)', '[data-flip-key="b"]', 'eqb-flip', 'y'))
    check('草稿卷左栏重排：在「移动」档的时长内落定', Number.isFinite(travelMs) && settled <= travelMs + 60, `settled ${Math.round(settled)}ms, --motion-travel ${travelMs}ms`)
    check('草稿卷左栏重排：当前格底板每一帧跟着那一行', frames.every(f => Math.abs(f.plate - f.b) < 1), frames.slice(0, 5).map(f => `${f.b.toFixed(0)}/${f.plate.toFixed(0)}`).join(' '))
    await page.close()

    // 17. 折叠块收着时用 hidden="until-found"：内容在页面里但不占地方；页内查找搜中（这里用文字片段链接，
    // 和 Ctrl+F 走同一条 beforematch）时直接展开、不演。只 Chromium（Safari 26.2 起才有，这里不量）。
    const base = `http://127.0.0.1:${vite.httpServer.address().port}/site-transitions-fold`
    const foldPage = await browser.newPage({ viewport: { width: 800, height: 600 } })
    await foldPage.goto(base)
    await foldPage.locator('.eqb-fold-summary').waitFor()
    await foldPage.waitForTimeout(200)
    const closed = await foldPage.evaluate(() => {
      const fold = document.querySelector('.eqb-fold')
      return { hidden: fold.getAttribute('hidden'), height: fold.getBoundingClientRect().height, text: fold.textContent.includes('quietharbour'),
        expanded: document.querySelector('.eqb-fold-summary').getAttribute('aria-expanded') }
    })
    check('折叠块收着：内容在页面里、hidden=until-found、不占地方', closed.hidden === 'until-found' && closed.height === 0 && closed.text && closed.expanded === 'false', JSON.stringify(closed))
    await foldPage.goto(`${base}#:~:text=quietharbour`)
    await foldPage.locator('.eqb-fold-summary[aria-expanded="true"]').waitFor({ timeout: 3000 }).catch(() => {})
    const found = await foldPage.evaluate(() => {
      const fold = document.querySelector('.eqb-fold')
      return { expanded: document.querySelector('.eqb-fold-summary').getAttribute('aria-expanded'), hidden: fold.getAttribute('hidden'),
        height: Math.round(fold.getBoundingClientRect().height), animating: document.getAnimations().length }
    })
    check('折叠块页内查找：搜中就展开，不演', found.expanded === 'true' && found.hidden === null && found.height > 0 && found.animating === 0, JSON.stringify(found))
    await foldPage.locator('.eqb-fold-summary').click()
    await foldPage.waitForTimeout(900)
    const reclosed = await foldPage.evaluate(() => document.querySelector('.eqb-fold').getAttribute('hidden'))
    check('折叠块页内查找：再收起又回到 until-found', reclosed === 'until-found', String(reclosed))
    await foldPage.close()

    for (const engine of ['chromium', 'webkit']) await checkPhoneDraftSheet(`http://127.0.0.1:${vite.httpServer.address().port}`, engine)

    // 19. 共享 Dialog 锁滚动（常显滚动条的浏览器）：开、关时背后的顶栏、正文、浮件每帧 0 位移，滚动条不出现也不消失；
    // 开着时滚轮、翻页键滚不动背后，对话框里自己的长正文照样能滚；关掉后滚动位置不变。
    // WebKit 也跑一遍（Safari 内核上拦截成立；它的无头版没有常显滚动条）。
    // CI 只装 chromium（verify.yml），没装 WebKit 的机器上跳过 WebKit 这一遍（本机和云端装了照跑）。
    for (const engine of ['chromium', 'webkit']) {
    if (engine === 'webkit' && !existsSync(webkit.executablePath())) { console.log('SKIP 对话框锁滚动 webkit：这台机器没装 WebKit'); continue }
    const classic = engine === 'chromium'
      ? await chromium.launch({ headless: true, channel: 'chromium', ignoreDefaultArgs: ['--hide-scrollbars'] })
      : await webkit.launch({ headless: true })
    try {
      for (const [kind, y] of [['short', 0], ['long', 900]]) {
        const dialogPage = await classic.newPage({ viewport: { width: 1470, height: 801 } })
        await dialogPage.goto(`http://127.0.0.1:${vite.httpServer.address().port}/site-transitions-dialog#${kind}`)
        await dialogPage.locator('.probe-main').waitFor()
        await dialogPage.evaluate((y) => scrollTo(0, y), y)
        // 先等版面稳住（WebKit 偶尔第一两帧还没把滚动条那条槽算进去，CI 忙时更明显）：连续 10 帧 html 宽和正文位置都不变。
        await dialogPage.evaluate(() => new Promise((done) => {
          let last = ''
          let same = 0
          const tick = () => {
            const now = document.documentElement.getBoundingClientRect().width + ',' + document.querySelector('.probe-main').getBoundingClientRect().x
            same = now === last ? same + 1 : 0
            last = now
            if (same >= 10) done()
            else requestAnimationFrame(tick)
          }
          requestAnimationFrame(tick)
        }))
        const watch = () => dialogPage.evaluate(() => {
          window.__dlgFrames = []
          const snap = () => {
            const r = (sel) => { const b = document.querySelector(sel).getBoundingClientRect(); return [Math.round(b.x * 10) / 10, Math.round(b.y * 10) / 10] }
            window.__dlgFrames.push({ top: r('.probe-topbar'), main: r('.probe-main'), chip: r('.probe-chip'), sy: scrollY, w: document.documentElement.getBoundingClientRect().width })
            if (window.__dlgFrames.length < 40) requestAnimationFrame(snap)
          }
          requestAnimationFrame(snap)
        })
        const frames = () => dialogPage.evaluate(() => window.__dlgFrames)
        const still = (list) => list.every(f => JSON.stringify(f) === JSON.stringify(list[0]))
        const label = (name) => `对话框锁滚动 ${engine}（${kind === 'short' ? '短页 scrollY 0' : '长页 scrollY 900'}）：${name}`
        await watch()
        await dialogPage.evaluate(() => window.__dialog(true))
        await dialogPage.waitForTimeout(800)
        const opening = await frames()
        check(label('打开时背后每帧不动、滚动条宽不变'), opening.length > 10 && still(opening), JSON.stringify([opening[0], opening.findIndex(f => JSON.stringify(f) !== JSON.stringify(opening[0])), opening.find(f => JSON.stringify(f) !== JSON.stringify(opening[0]))]))
        // 初始焦点落在对话框里的输入框上（输入框自己用这些键）：先挪开焦点，量的是按键拦截本身（审查 Nit）。
        await dialogPage.evaluate(() => document.activeElement?.blur())
        await dialogPage.mouse.move(60, 400)
        await dialogPage.mouse.wheel(0, 600)
        await dialogPage.keyboard.press('PageDown')
        await dialogPage.keyboard.press('End')
        await dialogPage.waitForTimeout(300)
        check(label('开着时滚轮和翻页键滚不动背后'), await dialogPage.evaluate(() => scrollY) === y, String(await dialogPage.evaluate(() => scrollY)))
        const inner = await dialogPage.locator('.eqb-dialog-body').boundingBox()
        await dialogPage.mouse.move(inner.x + inner.width / 2, inner.y + inner.height / 2)
        await dialogPage.mouse.wheel(0, 300)
        await dialogPage.waitForTimeout(300)
        const innerScroll = await dialogPage.evaluate(() => document.querySelector('.eqb-dialog-body').scrollTop)
        check(label('对话框自己的长正文照样能滚，背后不跟着滚'), innerScroll > 0 && await dialogPage.evaluate(() => scrollY) === y, `inner ${innerScroll}`)
        await dialogPage.locator('.probe-dialog-input').fill('')
        await dialogPage.locator('.probe-dialog-input').focus()
        await dialogPage.keyboard.type('x y')
        await dialogPage.keyboard.press('Home')
        await dialogPage.keyboard.type('z')
        check(label('对话框里的输入框照常用空格和 Home'), await dialogPage.locator('.probe-dialog-input').inputValue() === 'zx y', await dialogPage.locator('.probe-dialog-input').inputValue())
        await watch()
        await dialogPage.evaluate(() => window.__dialog(false))
        await dialogPage.waitForTimeout(800)
        const closing = await frames()
        check(label('关上时背后每帧不动、滚动位置回到原处'), closing.length > 10 && still(closing) && closing[0].sy === y && JSON.stringify(closing[0]) === JSON.stringify(opening[0]),
          JSON.stringify([opening[0], closing.find(f => JSON.stringify(f) !== JSON.stringify(opening[0])) ?? closing[0]]))
        if (kind === 'long') {
          // 关上那一下就解锁：退场动画期间程序回位（删题组后回列表的 scrollTo）不被拉回（审查 Must Fix）。
          await dialogPage.evaluate(() => window.__dialog(true))
          await dialogPage.waitForTimeout(400)
          await dialogPage.evaluate((y) => { window.__dialog(false); requestAnimationFrame(() => scrollTo(0, y + 200)) }, y)
          // 先等滚到，再留一会儿看有没有被拉回（忙的机器上 400ms 内可能还没滚）。
          await dialogPage.waitForFunction((to) => scrollY === to, y + 200, { polling: 'raf', timeout: 10_000 }).catch(() => {})
          await dialogPage.waitForTimeout(400)
          check(label('关上后程序滚动不被拉回'), await dialogPage.evaluate(() => scrollY) === y + 200, String(await dialogPage.evaluate(() => scrollY)))
        }
        await dialogPage.close()
      }
    } finally {
      await classic.close()
    }
    }
  } finally {
    await vite.close()
  }
}

// 18. 常显滚动条（Owner 的 Mac Chrome 设成「始终显示」、Windows 也是）：无头 Chromium 默认藏滚动条，前面的用例都量不到。
// 这里另起一个不藏滚动条的浏览器（1470×801）：页面高度跨过一屏时（首页展开卷行、短页换长页）顶栏、正文、右下角浮件横向一帧都不动；
// 讲评栏开合照样同一帧起步、连续让位。靠 html { scrollbar-gutter: stable }（index.css）。
async function checkClassicScrollbars(origin) {
  const browser = await chromium.launch({ headless: true, channel: 'chromium', ignoreDefaultArgs: ['--hide-scrollbars'] })
  try {
    const ctx = await browser.newContext({ viewport: { width: 1470, height: 801 } })
    const login = await ctx.request.post(`${origin}/api/auth/login`, { data: { username: USERNAME, password: PASSWORD } })
    if (!login.ok()) throw new Error(`login failed: ${login.status()}`)
    const page = await ctx.newPage()
    page.setDefaultTimeout(10_000)
    page.setDefaultNavigationTimeout(60_000) // 冷启动第一次开页要现编译，机器忙时不止几秒（BUB-764）
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    const label = (name) => `常显滚动条 · ${name}`
    await page.goto(`${origin}/`, { waitUntil: 'networkidle' })
    await page.waitForTimeout(600)
    // 量 html 盒子宽：没有滚动条时 Chrome 的 clientWidth 不扣留出的槽。
    const gutter = await page.evaluate(() => ({ gutter: innerWidth - document.documentElement.getBoundingClientRect().width, overflow: document.documentElement.scrollHeight > innerHeight }))
    check(label('不满一屏时也先留好滚动条的槽'), !gutter.overflow && gutter.gutter > 0, JSON.stringify(gutter))
    // 首页三段的行只跳转、不展开（2026-12-23）；展开卷行在浏览页量。
    await page.goto(`${origin}/?view=browse`, { waitUntil: 'networkidle' })
    await page.waitForTimeout(600)
    const tracks = { topbar: 'header.topbar', stage: '.concierge-stage', chip: '.basket-chip' }
    const xOnly = (run, name) => run.after.every(f => !f.o[name] || !run.base.o[name] || (f.o[name].x === run.base.o[name].x && f.o[name].w === run.base.o[name].w))
    for (const step of ['展开', '收起']) {
      await arm(page, tracks)
      const box = await page.locator('[data-paper-row-key] button.eqb-row-hit').first().boundingBox()
      await page.mouse.click(box.x + 160, box.y + box.height / 2)
      const run = await collect(page, 1300)
      const crossed = await page.evaluate(() => document.documentElement.scrollHeight > innerHeight)
      if (step === '展开') check(label('浏览页展开卷行：页面从不满一屏变成超过一屏'), crossed, await page.evaluate(() => `page ${document.documentElement.scrollHeight}px, window ${innerHeight}px`))
      for (const name of ['topbar', 'stage', 'chip']) {
        check(label(`浏览页${step}卷行：${name} 横向每一帧不动`), xOnly(run, name), describe(run, name))
      }
      await page.waitForTimeout(300)
    }
    await multiplyPapers(ctx, 10)
    await page.goto(`${origin}/`, { waitUntil: 'networkidle' })
    await page.waitForTimeout(600)
    await arm(page, { topbar: 'header.topbar' })
    await page.locator('.concierge-browse-entry').click()
    let run = await collect(page, 1500)
    const long = await page.evaluate(() => document.documentElement.scrollHeight > innerHeight)
    check(label('短页 → 长页（首页 → 浏览全部）：顶栏横向每一帧不动'), long && xOnly(run, 'topbar'), `long ${long} ${describe(run, 'topbar')}`)

    await page.goto(`${origin}/`, { waitUntil: 'networkidle' })
    await page.locator('[data-home-section="recent"] .eqb-row-hit').first().click()
    await page.locator('.paper-browse-content').waitFor()
    await page.waitForTimeout(1500)
    await arm(page, { sheet: '.paper-browse-zoom', panel: '.paper-browse-lecture-panel' })
    await page.evaluate(() => document.querySelector('.paper-browse-group-dock-slot:not([hidden]) .paper-browse-group-dock-lecture').click())
    run = await collect(page, 1200)
    const sheetAt = run.after.findIndex(f => f.o.sheet && run.base.o.sheet && f.o.sheet.x !== run.base.o.sheet.x)
    const panelAt = run.after.findIndex(f => f.o.panel && f.o.panel.op > 0)
    check(label('讲评栏打开：纸和讲评栏同一帧起步'), startsTogether(run, sheetAt, panelAt), `sheet 第 ${sheetAt} 帧 ${run.after[sheetAt]?.t}ms, panel 第 ${panelAt} 帧 ${run.after[panelAt]?.t}ms`)
    const xs = [run.base, ...run.after].filter(f => f.o.sheet).map(f => ({ v: f.o.sheet.x, ft: f.ft }))
    const pace = steepestStep(xs)
    check(label('讲评栏打开：纸连续让位（最快一帧 ≤ 全程 15%）'), pace.whole > 8 && pace.smooth, JSON.stringify(pace))
    check(label('没有页面错误'), errors.length === 0, errors.join(' | '))
    await ctx.close()
  } finally {
    await browser.close()
  }
}


// ---- 三期：手机底部面板（BUB-505）----
// 每帧记：面板上沿和透明度、要看的其他元素的上沿和透明度、窗口滚动。按下（pointerdown / click）那一刻起算。
async function watchSheet(page, tracks, ms, act) {
  return page.evaluate(async ({ tracks, ms, act }) => {
    const frames = []
    let t0 = null
    let clickMs = 0
    const read = () => {
      const o = {}
      for (const [name, track] of Object.entries(tracks)) {
        const el = document.querySelector(track.selector ?? track)
        if (!el) { o[name] = null; continue }
        const r = el.getBoundingClientRect()
        // 这一帧里那段动画自己走到哪儿（0–1，已经过曲线）；没有这段动画是 null。
        const anim = track.anim ? document.getAnimations().find(a => a.id === track.anim && a.effect.target.contains(el)) : null
        const timing = anim?.effect.getComputedTiming()
        // left：按动画自己的时钟还差多少毫秒走完；还没定起点是 null。
        const left = anim?.startTime == null ? null : anim.startTime + timing.endTime - document.timeline.currentTime
        o[name] = { p: timing?.progress ?? null, left, y: Math.round(r.top * 10) / 10, h: Math.round(r.height), op: Math.round(Number(getComputedStyle(el).opacity) * 1000) / 1000,
          selected: el.getAttribute('aria-selected') }
      }
      return o
    }
    const base = read()
    await new Promise((done) => {
      const snap = () => {
        frames.push({ t: performance.now() - t0, at: document.timeline.currentTime, sy: scrollY, o: read() })
        if (performance.now() - t0 < ms) requestAnimationFrame(snap)
        else done()
      }
      t0 = performance.now()
      // eslint-disable-next-line no-new-func
      new Function(act)()
      // 点下去的同一拍先记一帧（React 在 click 里同步提交，layout effect 已经跑过）。
      frames.push({ t: 0, at: document.timeline.currentTime, sy: scrollY, o: read() })
      clickMs = Math.round(performance.now() - t0)
      requestAnimationFrame(snap)
    })
    return { base, frames, clickMs, vh: innerHeight }
  }, { tracks, ms, act })
}

// 真帧跟着动画走（BUB-672）：每一帧都在动画那一刻该在的位置（差 ≤ 2px）、只往一个方向、看得到中间帧，而且动画走满自己的时长
// 才拿掉（半路被取消或提前结束，元素会一帧跳到终点）。没有动画、一帧跳到位、中途多跳一下都会红。机器忙时掉一帧，两帧之间本来就走得更远（12-23 误红：少了 0.56 那一帧，一步从 0.31 走到 0.74，42%，上限 40%），所以真帧
// 不看步长；「一格不超过全程 40%」由同一个动作的拨时间那一条管，那里每格固定 16.7ms，和机器忙闲无关。
function checkFollows(label, what, run, track, start = (run.base?.[track] ?? run.frames.find(f => f.o[track])?.o[track])?.y) {
  const seen = run.frames.filter(f => f.o[track]).map(f => ({ t: Math.round(f.t), at: f.at, ...f.o[track] }))
  const end = seen.at(-1)?.y
  const total = Math.abs(end - start)
  const moving = seen.filter(f => f.p !== null && f.p < 1)
  // 动画还没挂上时在起点，走完拿掉以后在终点。
  const first = seen.findIndex(f => f.p !== null)
  const due = (f, i) => f.p === null ? (i < first ? start : end) : end + (start - end) * (1 - f.p)
  const off = Math.max(...seen.map((f, i) => Math.abs(f.y - due(f, i))))
  // 走着的最后一帧说还差多少毫秒，下一帧不在走了就得真过了这么久（时钟是动画自己的，掉帧不影响）。
  const cut = Math.max(0, ...seen.slice(1).map((f, i) => {
    const prev = seen[i]
    return prev.p !== null && prev.p < 1 && prev.left !== null && (f.p === null || f.p === 1) ? prev.left - (f.at - prev.at) : 0
  }))
  const gap = Math.max(...seen.slice(1).map((f, i) => f.t - seen[i].t))
  const middle = moving.filter(f => f.p > 0.02 && f.p < 0.98).length
  check(label(`${what}（每帧都在动画该到的位置、走满时长、不一帧跳）`), total > 20 && middle >= 1 && off <= 2 && cut <= 1 && monotonic(seen.map(f => f.y), Math.sign(end - start)),
    `最多差 ${off.toFixed(1)}px，中间 ${middle} 帧，提前 ${cut.toFixed(0)}ms 结束，最长隔 ${gap}ms 一帧，全程 ${total} · ${seen.slice(0, 24).map(f => `${f.t}ms:${Math.round(f.y)}/${f.p === null ? '-' : f.p.toFixed(2)}`).join(' ')}`)
}

// 拨时间取样（两家引擎都可靠，不看机器忙闲）：触发动作，等那段动画挂上，暂停，按 16.7ms 一格把时间拨过去，每格量一次。
// prop 'y' = 元素上沿，'op' = 透明度。others 里的动画 id 只看它们是不是和主动画同一拍挂上。
async function seekSample(page, act, selector, animId, prop, others = [], extra = null) {
  return page.evaluate(async ({ act, selector, animId, prop, others, extra }) => {
    // eslint-disable-next-line no-new-func
    new Function(act)()
    const find = (id) => document.getAnimations().find(a => a.id === id && a.playState !== 'finished')
    let anim = null
    // 几行一起走时，拨的要是量的那一行自己的动画。
    const own = () => { const el = document.querySelector(selector); return el && document.getAnimations().find(a => a.id === animId && a.playState !== 'finished' && a.effect.target.contains(el)) }
    for (let i = 0; i < 40 && !anim; i += 1) { anim = own() ?? find(animId); if (!anim) await new Promise(r => setTimeout(r, 5)) }
    if (!anim) return null
    const together = Object.fromEntries(others.map(id => [id, Boolean(find(id))]))
    anim.pause()
    const duration = anim.effect.getTiming().duration
    const el = document.querySelector(selector)
    const series = []
    const extras = []
    const h0 = Math.round(el.getBoundingClientRect().height)
    const times = []
    for (let t = 0; t < duration; t += 1000 / 60) times.push(t)
    times.push(duration)
    for (const t of times) {
      anim.currentTime = t
      series.push(prop === 'op' ? Number(getComputedStyle(el).opacity) : Math.round(el.getBoundingClientRect().top * 10) / 10)
      // 另一层（比如垫在下面的替身）同一格在哪儿；不在页面上记 null。
      if (extra) { const x = document.querySelector(extra); extras.push(x ? Math.round(x.getBoundingClientRect().top * 10) / 10 : null) }
    }
    anim.finish()
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
    const extraAfter = extra ? Boolean(document.querySelector(extra)) : null
    return { duration, series, extras, extraAfter, together, h0, vh: innerHeight }
  }, { act, selector, animId, prop, others, extra })
}
// 卸掉的面板留下的替身也带 .eqb-docked-sheet，量「现在这块面板」时要排除。
// 讲评从跟随卡片上这一篇的「讲评」开（BUB-739）。
const CARD_LECTURE = '.paper-browse-group-dock-slot:not([hidden]) .paper-browse-group-dock-lecture'
const SHEET = '.eqb-docked-sheet:not(.eqb-docked-sheet--ghost)'
const GHOST = '.eqb-docked-sheet--ghost'
const SHEET_ENTER = { selector: SHEET, anim: 'eqb-docked-sheet-enter' }
const waitNoGhost = (page) => page.waitForFunction(() => !document.querySelector('.eqb-docked-sheet--ghost'), null, { timeout: 3000 })
// 沉下去（退场）：只往下、步长递减、至少 8 个位置，最后整块到屏幕外。s 是每格上沿。
function sinkVerdict(s, h) {
  const steps = s.slice(1).map((v, i) => v - s[i])
  const moving = steps.slice(Math.max(0, steps.findIndex(d => d > 0.01)))
  return {
    monotonic: steps.every(d => d >= -0.01),
    decreasing: moving.every((d, i) => i === 0 || d <= moving[i - 1] + 0.5),
    distinct: new Set(s.map(v => Math.round(v))).size,
    // 至少沉下自己整块的高：手机草稿卷的面板坐在底部标签上面，沉到标签后面就算看不见了。
    offscreen: s.at(-1) - s[0] >= h - 1,
  }
}
function checkSink(label, sample, what) {
  if (!sample) { check(label(`${what}：有沉下去的动画（不一帧消失）`), false); return }
  const v = sinkVerdict(sample.series, sample.h0)
  const trace = sample.series.map(Math.round).join(',')
  check(label(`${what}：每格只往下、不回弹`), v.monotonic, trace)
  check(label(`${what}：步长递减（一开始快、慢慢停）`), v.decreasing, trace)
  check(label(`${what}：至少 8 个不同位置`), v.distinct >= 8, `${v.distinct}`)
  check(label(`${what}：走完整块在屏幕外才拿掉`), v.offscreen && sample.extraAfter === false, `${sample.series[0]} → ${sample.series.at(-1)}（高 ${sample.h0}）after ${sample.extraAfter}`)
}
const monotonic = (s, dir) => s.every((v, i) => i === 0 || (dir < 0 ? v <= s[i - 1] + 0.01 : v >= s[i - 1] - 0.01))
// 面板升起（出现类，Fable 12-12 09:45 PT 口径，替换「最快一帧 ≤ 全程 15%」——那条只管走位类）：
// ① 第一帧露出不超过全程 40%；② 每帧单调，不回弹不倒退；③ 步长递减，最大一步是第一步；
// ④ 最后 3 帧每帧 ≤ 2px，落定后不再动；⑤ 全程至少 8 个不同位置。s 是每帧上沿，start 是升起前的位置（落脚处 + 自己的高 + 多压的一截）。
function riseVerdict(s, start) {
  const all = [start, ...s]
  const total = Math.abs(all.at(-1) - start)
  const steps = all.slice(1).map((v, i) => all[i] - v)
  const firstShare = total ? (start - s[0]) / total : 1
  // 从第一步真动起算。
  const moving = steps.slice(Math.max(0, steps.findIndex(d => d > 0.01)))
  const decreasing = moving.every((d, i) => i === 0 || d <= moving[i - 1] + 0.5)
  const maxFirst = steps.findIndex(d => d > 0.01) === steps.indexOf(Math.max(...steps))
  const tail = steps.filter(d => d > 0.01).slice(-3)
  const distinct = new Set(all.map(v => Math.round(v))).size
  return { total, firstShare, monotonic: steps.every(d => d >= -0.01), decreasing, maxFirst, tailOk: tail.every(d => d <= 2), distinct }
}
function checkRise(label, sample, mode = '拨时间') {
  if (!sample) { check(label(`${mode}：面板有升起的动画`), false); return }
  const v = riseVerdict(sample.series, sample.start)
  const trace = sample.series.map(Math.round).join(',')
  check(label(`${mode}：第一帧露出不超过全程 40%`), v.firstShare <= 0.4, `${Math.round(v.firstShare * 100)}% · ${trace}`)
  check(label(`${mode}：每帧只往上、不回弹不倒退`), v.monotonic && v.total > 20, trace)
  check(label(`${mode}：步长递减，最大一步是第一步`), v.decreasing && v.maxFirst, trace)
  check(label(`${mode}：最后 3 帧每帧 ≤ 2px`), v.tailOk, trace)
  check(label(`${mode}：全程至少 8 个不同位置`), v.distinct >= 8, `${v.distinct} · ${trace}`)
}
// 走位的拨时间：只往一个方向，每格不超过全程 40%。
function checkSteps(name, sample) {
  if (!sample) { check(`${name}：有走位的动画（不一帧跳）`, false); return }
  const s = sample.series
  const total = Math.abs(s.at(-1) - s[0])
  const step = Math.max(...s.slice(1).map((v, i) => Math.abs(v - s[i])))
  check(`${name}：连续走（最大一格 ≤ 全程 40%）`, total > 20 && step <= total * 0.4 && monotonic(s, Math.sign(s.at(-1) - s[0])), `${Math.round(step / total * 100)}% · ${s.map(Math.round).join(',')}`)
}
// 拨时间的结果补上起点：第 0 格就是起点（动画 currentTime 0）。
const seekRise = (sample) => sample && { ...sample, start: sample.series[0], series: sample.series.slice(1) }
// 真帧（rAF）：落定后还动不动；起点按 落脚处 + 高 + 多压的 16px（--eqb-docked-sheet-rise-overshoot）。
function frameRise(run, settleMs = 300) {
  const seen = run.frames.filter(f => f.o.sheet)
  if (!seen.length) return null
  const final = seen.at(-1).o.sheet
  const settledAt = seen.find((f, i) => seen.slice(i).every(g => g.o.sheet.y === final.y))?.t ?? Infinity
  const after = seen.filter(f => f.t > settledAt && f.t <= settledAt + settleMs)
  return { start: final.y + final.h + 16, still: after.every(f => f.o.sheet.y === final.y) }
}

// 20. 整卷页（真构建），iPhone 13 尺寸。
async function checkPhonePaperSheet(origin, engine) {
  if (engine === 'webkit' && !existsSync(webkit.executablePath())) { console.log('SKIP 手机整卷 webkit：这台机器没装 WebKit'); return }
  const browser = engine === 'chromium' ? await chromium.launch({ headless: true, channel: 'chromium' }) : await webkit.launch({ headless: true })
  try {
    for (const reduced of [false, true]) {
      const ctx = await browser.newContext({ ...devices['iPhone 13'], deviceScaleFactor: 1, reducedMotion: reduced ? 'reduce' : 'no-preference' })
      const login = await ctx.request.post(`${origin}/api/auth/login`, { data: { username: USERNAME, password: PASSWORD } })
      if (!login.ok()) throw new Error(`login failed: ${login.status()}`)
      const page = await ctx.newPage()
      const errors = []
      page.on('pageerror', e => errors.push(e.message))
      const label = (name) => `手机整卷 ${engine}${reduced ? '（减少动态效果）' : ''}：${name}`
      const openMiddle = async () => {
        await page.goto(`${origin}/`, { waitUntil: 'networkidle' })
        await page.locator('[data-home-section="recent"] .eqb-row-hit').first().click()
        await page.locator('.paper-browse-content').waitFor()
        await page.waitForTimeout(1500)
        // 滚到卷子中段（手机上有题组条时滚的是卷面容器，没有时滚窗口）。
        await page.evaluate(() => {
          const scroller = document.querySelector('.paper-browse-page--group-dock > .paper-browse-shell')
          if (scroller && scroller.scrollHeight > scroller.clientHeight + 10) scroller.scrollTop = 900
          else scrollTo(0, 900)
        })
        await page.waitForTimeout(700)
        const found = await page.evaluate(() => {
          const anchor = [...document.querySelectorAll('.paper-browse-content :is(p, li, td, h2, h3)')].find(e => e.getBoundingClientRect().top > 160)
          if (anchor) anchor.setAttribute('data-reading-probe', '')
          return Boolean(anchor)
        })
        check(label('卷子中段找得到正在读的那一行'), found)
      }
      await openMiddle()
      const hadDock = await page.locator('.paper-browse-group-dock:not([hidden])').count() > 0
      // 直接触发按钮（顶栏跟着卷面滚走，Playwright 的 click 会先把按钮滚回来）。
      // 开是跟随卡片的「讲评」，关是面板把手那一行的「关闭讲评」（BUB-739：讲评离开顶栏）。
      const toggle = `(document.querySelector('[aria-label="关闭讲评"]') ?? document.querySelector('.paper-browse-group-dock-slot:not([hidden]) .paper-browse-group-dock-lecture')).click()`
      const tracks = { sheet: SHEET_ENTER, dock: '.paper-browse-group-dock:not([hidden])', reading: '[data-reading-probe]' }
      if (engine === 'chromium') {
        // 真帧（rAF）：正在读的那行不动、窗口不滚；面板 100ms 内出现；题组条淡出有中间帧。
        const barHeight = () => page.evaluate(() => document.querySelector('.paper-browse-page > .topbar').getBoundingClientRect().height)
        // 过了 100ms 就重开卷再量，最多三次，按中位判（和电脑一样）。
        let bar, run
        const { seen: shown } = await quickest(label('开讲评'), async (again) => {
          if (again) await openMiddle()
          bar = await barHeight()
          const cpu = await mainThreadCpu(page)
          const { result, spent } = await spend(cpu, () => watchSheet(page, tracks, 900, toggle))
          run = result
          const at = run.frames.findIndex(f => f.o.sheet)
          // 第 0 帧就在点下的同一拍里，它花的时间是这一下本身算了多久（clickMs）。
          return { run, respond: at < 0 ? null : Math.round(run.frames[at].t || run.clickMs), frames: at, cost: await cpu.cost(spent) }
        })
        // 从卡片开的是一组讲评，面板直接到半屏，顶栏第二行收起（BUB-739）：卷面只跟着上移这一行的高，一路往上，不多挪。
        const yielded = bar - await barHeight()
        const readingYs = run.frames.map(f => f.o.reading?.y).filter(v => v !== undefined)
        const drift = readingYs.length ? Math.max(...readingYs) - Math.min(...readingYs) : null
        check(label('开讲评：正在读的那行只跟着顶栏第二行收起上移，窗口不滚'), drift !== null && yielded > 0 && Math.abs(drift - yielded) <= 1 && monotonic(readingYs, -1) && run.frames.every(f => f.sy === run.frames[0].sy), `drift ${drift} 顶栏少了 ${yielded}`)
        const seen = run.frames.filter(f => f.o.sheet)
        check(label('开讲评：面板 100ms 内出现'), respondsFast(shown, LECTURE_COST.phone), showTries(shown))
        if (!reduced) {
          const real = frameRise(run)
          checkFollows(label, '真帧：面板从底边升起', run, 'sheet', real?.start)
          check(label('真帧：落定后 300ms 内 0 位移'), Boolean(real?.still))
        }
        if (reduced) check(label('开讲评：面板位置一帧到（不升起），只淡入'), new Set(seen.map(f => f.o.sheet.y)).size === 1 && seen.some(f => f.o.sheet.op > 0 && f.o.sheet.op < 1),
          seen.slice(0, 5).map(f => `${f.o.sheet.y}/${f.o.sheet.op}`).join(' '))
        if (hadDock) check(label('开讲评：题组条淡出有中间帧（不一帧消失）'), run.frames.filter(f => f.o.dock && f.o.dock.op > 0 && f.o.dock.op < 1).length >= 2)
        await page.waitForTimeout(300)
        const back = await watchSheet(page, tracks, 600, toggle)
        if (hadDock) check(label('合上讲评：题组条淡回来有中间帧'), back.frames.filter(f => f.o.dock && f.o.dock.op > 0 && f.o.dock.op < 1).length >= 2 && back.frames.at(-1).o.dock?.op === 1)
        await page.waitForTimeout(300)
      }
      if (!reduced) {
        // 拨时间：面板升起的每一格、题组条和面板同一拍起步。
        const rise = await seekSample(page, toggle, SHEET, 'eqb-docked-sheet-enter', 'y', ['pb-lecture-dock'])
        checkRise(label, seekRise(rise))
        if (hadDock) check(label('开讲评：题组条和面板同一拍起步淡出'), rise?.together['pb-lecture-dock'] === true, JSON.stringify(rise?.together))
        await page.waitForTimeout(400)
        await page.evaluate(toggle)
        await page.waitForTimeout(400)
        await waitNoGhost(page)
        // 28. 讲评开着（收起档）点一道题：面板拉到半屏、卷面跟着顶栏收起上移，两样同一拍起步、连续走，不一帧跳。
        const stem = "(() => { const b = [...document.querySelectorAll('.paper-browse-content .ps-question')].find(e => { const r = e.getBoundingClientRect(); return !e.classList.contains('ps-question--active') && r.top > 140 && r.top < innerHeight - 200 }); if (b) b.click(); else window.__noStem = true })()"
        const openAndSettle = async () => {
          // 先把一道题滚到屏幕中间，再往回划一点让顶栏露出来（顶栏往下读时会收走，Fable 要求在顶栏看得见时量）。
          await page.evaluate(() => document.querySelector('.paper-browse-content .ps-question')?.scrollIntoView({ block: 'center' }))
          await page.waitForTimeout(300)
          await page.evaluate(() => { const shell = document.querySelector('.paper-browse-page--group-dock > .paper-browse-shell'); (shell && shell.scrollHeight > shell.clientHeight + 10 ? shell : window).scrollBy(0, -80) })
          await page.waitForTimeout(500)
          await page.evaluate(toggle)
          await page.waitForTimeout(500)
          // 上一次在半屏合上的，再开还是半屏：先收回一行，点题才会换档。
          if (await page.evaluate(() => document.querySelector('.eqb-docked-sheet')?.dataset.snap !== 'peek')) {
            await page.evaluate(() => document.querySelector('.eqb-docked-sheet-close')?.click())
            await page.waitForTimeout(500)
          }
        }
        if (engine === 'chromium') {
          await openAndSettle()
          // 顶栏第二行的淡出副本要盖在卷面前面（卷面的字同一帧已铺到那一条里，盖反了就等于一帧消失）。
          const front = await page.evaluate(async (act) => {
            const row = document.querySelector('.paper-browse-page > .topbar .topbar-actions-page').getBoundingClientRect()
            // eslint-disable-next-line no-new-func
            new Function(act)()
            await new Promise(requestAnimationFrame)
            const ghosts = [...document.querySelectorAll('.pb-chrome-ghost')]
            for (const g of ghosts) { g.inert = false; g.style.pointerEvents = 'auto' }
            const y = Math.max(4, row.bottom - 6)
            const hit = document.elementFromPoint(innerWidth / 2, y)
            return { y, bottom: row.bottom, ghosts: ghosts.length, ok: Boolean(hit?.closest('.pb-chrome-ghost')) }
          }, stem)
          check(label('点题：顶栏第二行淡出时在卷面前面（不被卷面的字一帧盖掉）'), front.bottom > 10 && front.ok, JSON.stringify(front))
          await page.waitForTimeout(500)
          await page.evaluate(toggle)
          await page.waitForTimeout(500)
          await openAndSettle()
          const run = await watchSheet(page, { sheet: { selector: SHEET, anim: 'eqb-docked-sheet-snap' }, shell: { selector: '.paper-browse-content', anim: 'pb-lecture-sheet-raise' }, chrome: '.pb-chrome-ghost', row: '.paper-browse-page > .topbar .topbar-actions-page:not(.pb-chrome-ghost)' }, 600, stem)
          checkFollows(label, '点题真帧：面板拉高', run, 'sheet')
          checkFollows(label, '点题真帧：卷面跟着顶栏收起上移', run, 'shell')
          // 顶栏第二行：收起时原处的副本淡出（有中间帧），真的那行已经不占位；走完副本拿掉。
          const chromeOps = run.frames.map(f => f.o.chrome?.op).filter(v => v !== undefined)
          check(label('点题真帧：顶栏第二行淡出（不一帧消失）'), chromeOps.filter(v => v > 0.02 && v < 0.98).length >= 2 && monotonic(chromeOps, -1) && !run.frames.at(-1).o.chrome
            && run.frames.slice(1).every(f => !f.o.row || f.o.row.h === 0), chromeOps.join(','))
          await page.waitForTimeout(300)
          // 点的那道题露在面板上面：题干底边不低于面板顶边上方 12px（题干太高时顶边贴顶栏下方 12px）。
          const shown = await page.evaluate(() => {
            const q = document.querySelector('.paper-browse-content .ps-question--active')
            const stemEl = q?.querySelector('.ps-question-stem-button, .ps-question-stem') ?? q
            const r = stemEl?.getBoundingClientRect()
            const sheetTop = document.querySelector('.eqb-docked-sheet:not(.eqb-docked-sheet--ghost)').getBoundingClientRect().top
            const barBottom = document.querySelector('.paper-browse-page > .topbar').getBoundingClientRect().bottom
            return r && { top: Math.round(r.top), bottom: Math.round(r.bottom), sheetTop: Math.round(sheetTop), barBottom: Math.round(barBottom) }
          })
          check(label('点题：点的那道题题干露在面板上方 12px'), Boolean(shown) && (shown.bottom <= shown.sheetTop - 11 || Math.abs(shown.top - (shown.barBottom + 12)) <= 1), JSON.stringify(shown))
          // 合上讲评（半屏）：题组条淡回来那段垫在沉下去的面板下面；顶栏第二行淡入。
          const layers = await page.evaluate(async (act) => {
            new Function(act)()
            await Promise.resolve()
            await new Promise(r => setTimeout(r, 0))
            const z = (sel) => { const el = document.querySelector(sel); return el ? getComputedStyle(el).zIndex : null }
            const out = { dock: z('.paper-browse-group-dock:not([hidden])'), ghost: z('.eqb-docked-sheet--ghost') }
            document.getAnimations().forEach(a => a.finish())
            return out
          }, toggle)
          check(label('合上讲评：题组条淡回来时垫在沉下去的面板下面'), layers.dock === null || (Number(layers.dock) < Number(layers.ghost)), JSON.stringify(layers))
          await page.waitForTimeout(500)
          await waitNoGhost(page)
          await openAndSettle()
          await page.evaluate(stem)
          await page.waitForTimeout(500)
          const back = await watchSheet(page, { row: '.paper-browse-page > .topbar .topbar-actions-page:not(.pb-chrome-ghost)' }, 400, "document.querySelector('.eqb-docked-sheet-close').click()")
          // 第 0 格是点下去同一拍读的（还没画），从第一帧算。
          const rowOps = back.frames.slice(1).map(f => f.o.row?.op).filter(v => v !== undefined)
          check(label('收回一行：顶栏第二行淡入（不一帧出现）'), rowOps.filter(v => v > 0.02 && v < 0.98).length >= 2 && monotonic(rowOps, 1) && rowOps.at(-1) === 1, rowOps.join(','))
          await page.waitForTimeout(300)
          await page.evaluate(toggle)
          await page.waitForTimeout(500)
          await waitNoGhost(page)
        }
        await openAndSettle()
        const shellRaise = await seekSample(page, stem, '.paper-browse-content', 'pb-lecture-sheet-raise', 'y')
        // WebKit 上拨时间时，卷面位置会和滚动修正交错，量出假象；真帧那条在上面（也只 Chromium）。
        if (engine === 'chromium') checkSteps(label('点题拨时间：卷面跟着顶栏收起上移'), shellRaise)
        await page.waitForTimeout(500)
        await page.evaluate(toggle)
        await page.waitForTimeout(500)
        await waitNoGhost(page)
        await openAndSettle()
        const raise = await seekSample(page, stem, SHEET, 'eqb-docked-sheet-snap', 'y', ['pb-lecture-sheet-raise'])
        check(label('点题：找得到看得见的题'), await page.evaluate(() => !window.__noStem), await page.evaluate(() => JSON.stringify({ q: document.querySelectorAll('.ps-question').length,
          qid: [...new Set([...document.querySelectorAll('[data-question-id]')].slice(0, 5).map(e => e.tagName + '.' + e.className))],
          vis: [...document.querySelectorAll('.ps-question')].slice(0, 4).map(e => Math.round(e.getBoundingClientRect().top)), snap: document.querySelector('.eqb-docked-sheet')?.dataset.snap,
          btn: [...document.querySelectorAll('.paper-browse-content button')].slice(0, 6).map(e => e.className) })))
        checkRise(label, seekRise(raise), '点题拨时间')
        check(label('点题：卷面和面板同一拍起步'), raise?.together['pb-lecture-sheet-raise'] === true, JSON.stringify(raise?.together))
        await page.waitForTimeout(400)
        // 29. 半屏时合上讲评：面板沉下去，卷面跟着顶栏回来同一拍往下走。
        const sink = await seekSample(page, toggle, GHOST, 'eqb-docked-sheet-leave', 'y', ['pb-lecture-sheet-raise'], GHOST)
        checkSink(label, sink, '半屏合上讲评拨时间')
        check(label('半屏合上：卷面和面板同一拍起步'), sink?.together['pb-lecture-sheet-raise'] === true, JSON.stringify(sink?.together))
        await page.waitForTimeout(400)
      }
      check(label('没有页面错误'), errors.length === 0, errors.join(' | '))
      await ctx.close()
    }
  } finally {
    await browser.close()
  }
}

// 21–23. 草稿卷手机（真 DraftPhoneTabs / DraftPhoneGroupSheet 挂在合成页上）。
async function checkPhoneDraftSheet(base, engine) {
  if (engine === 'webkit' && !existsSync(webkit.executablePath())) { console.log('SKIP 手机草稿卷 webkit：这台机器没装 WebKit'); return }
  const browser = engine === 'chromium' ? await chromium.launch({ headless: true, channel: 'chromium' }) : await webkit.launch({ headless: true })
  try {
    for (const reduced of [false, true]) {
      const ctx = await browser.newContext({ ...devices['iPhone 13'], deviceScaleFactor: 1, reducedMotion: reduced ? 'reduce' : 'no-preference' })
      const page = await ctx.newPage()
      const errors = []
      page.on('pageerror', e => errors.push(e.message))
      await page.goto(`${base}/site-transitions-phone-sheet`)
      await page.locator('.eqb-bottom-tabs').waitFor()
      await page.waitForTimeout(300)
      const label = (name) => `手机草稿卷 ${engine}${reduced ? '（减少动态效果）' : ''}：${name}`
      const tab = (id) => `document.querySelector('.eqb-bottom-tab[aria-controls="draft-phone-panel-${id}"]').click()`
      if (reduced) {
        const fade = await seekSample(page, 'window.__select(true)', SHEET, 'eqb-docked-sheet-enter', 'op')
        const ys = await page.evaluate(() => document.querySelector('.eqb-docked-sheet:not(.eqb-docked-sheet--ghost)').getAnimations().length)
        check(label('点结构行：面板只淡入、不升起'), Boolean(fade) && monotonic(fade.series, 1) && fade.series[0] === 0 && fade.series.at(-1) === 1 && ys === 0,
          fade ? fade.series.map(v => v.toFixed(2)).join(',') : 'no animation')
      } else {
        checkRise(label, seekRise(await seekSample(page, 'window.__select(true)', SHEET, 'eqb-docked-sheet-enter', 'y')))
        if (engine === 'chromium') {
          await page.evaluate(() => window.__select(false))
          await waitNoGhost(page)
          const run = await watchSheet(page, { sheet: SHEET_ENTER }, 800, 'window.__select(true)')
          const real = frameRise(run)
          checkFollows(label, '真帧：面板从底边升起', run, 'sheet', real?.start)
          check(label('真帧：落定后 300ms 内 0 位移'), Boolean(real?.still))
          // 操作面板升起时在底部标签后面：底部那条每帧都是标签。
          await page.evaluate(() => window.__select(false))
          await waitNoGhost(page)
          const layers = await layerFrames(page, 'window.__select(true)', 400)
          check(label('操作面板升起：底部标签一直在它前面'), layers.every(f => f.bottom === 'tabs'), [...new Set(layers.map(f => f.bottom))].join(','))
          const down = await layerFrames(page, 'window.__select(false)', 400)
          check(label('操作面板沉下：底部标签一直在它前面'), down.every(f => f.bottom === 'tabs'), [...new Set(down.map(f => f.bottom))].join(','))
          await waitNoGhost(page)
          await page.evaluate(() => window.__select(true))
        }
      }
      await page.waitForTimeout(400)
      // 底部标签：结构 → 卷面。真帧看高亮和标签栏；拨时间看淡入。
      const tracks = { tabs: '.eqb-bottom-tabs', paper: '#draft-phone-panel-paper', tabPaper: '.eqb-bottom-tab[aria-controls="draft-phone-panel-paper"]' }
      const run = await watchSheet(page, tracks, 400, tab('paper'))
      const firstFrame = run.frames[1]
      check(label('标签：下一帧高亮就换了'), firstFrame?.o.tabPaper?.selected === 'true', JSON.stringify(firstFrame?.o.tabPaper))
      check(label('标签：标签栏一帧不动'), run.frames.every(f => f.o.tabs && f.o.tabs.y === run.base.tabs.y && f.o.tabs.h === run.base.tabs.h), JSON.stringify(run.base.tabs))
      check(label('标签：新面板不横移不竖移'), new Set(run.frames.map(f => f.o.paper?.y).filter(v => v !== undefined)).size <= 1)
      await page.evaluate(tab('structure'))
      await page.waitForTimeout(300)
      const fade = await seekSample(page, tab('paper'), '#draft-phone-panel-paper', 'eqb-bottom-tabs-panel', 'op')
      check(label('标签：新面板淡入（0 → 1，不硬切），200ms 内走完'), Boolean(fade) && fade.series[0] === 0 && fade.series.at(-1) === 1 && monotonic(fade.series, 1)
        && fade.series.filter(v => v > 0.05 && v < 0.95).length >= 2 && fade.duration <= 200, fade ? `${fade.duration}ms ${fade.series.map(v => v.toFixed(2)).join(',')}` : 'no animation')
      await page.waitForTimeout(300)
      // 连点：卷面 → 设置 → 结构，只认最后一次。
      await page.evaluate(() => {
        for (const id of ['settings', 'structure']) document.querySelector(`.eqb-bottom-tab[aria-controls="draft-phone-panel-${id}"]`).click()
      })
      await page.waitForTimeout(400)
      const last = await page.evaluate(() => ({ selected: document.querySelector('.eqb-bottom-tab[aria-selected="true"]').getAttribute('aria-controls'),
        op: getComputedStyle(document.querySelector('#draft-phone-panel-structure')).opacity, settings: Boolean(document.querySelector('#draft-phone-panel-settings')) }))
      check(label('标签：连点只认最后一次'), last.selected === 'draft-phone-panel-structure' && last.op === '1' && !last.settings, JSON.stringify(last))

      if (!reduced) {
        // 22. 升到一半按住把手往下拖：先收掉，把升起放慢到 1.2 秒线性，升到一半时按下。
        await page.evaluate(() => window.__select(false))
        await waitNoGhost(page)
        await page.evaluate(() => { document.documentElement.style.setProperty('--eqb-docked-sheet-rise', '1200ms linear'); window.__select(true) })
        await page.waitForTimeout(450)
        const grab = await page.evaluate(() => {
          const r = document.querySelector('.eqb-docked-sheet-handle').getBoundingClientRect()
          return { x: r.left + r.width / 2, y: r.top + r.height / 2, top: document.querySelector('.eqb-docked-sheet:not(.eqb-docked-sheet--ghost)').getBoundingClientRect().top, vh: innerHeight }
        })
        await page.mouse.move(grab.x, grab.y)
        await page.mouse.down()
        await page.waitForTimeout(150)
        const held = await page.evaluate(() => document.querySelector('.eqb-docked-sheet:not(.eqb-docked-sheet--ghost)').getBoundingClientRect().top)
        await page.mouse.move(grab.x, grab.y + 12, { steps: 3 })
        const dragged = await page.evaluate(() => document.querySelector('.eqb-docked-sheet:not(.eqb-docked-sheet--ghost)').getBoundingClientRect().top)
        check(label('升到一半按住：还没升到位、按住就停（不再往上走）'), grab.top < grab.vh && Math.abs(held - grab.top) <= 40 && held > 0, `grab ${grab.top} held ${held}`)
        check(label('升到一半往下拖：从按住的位置跟手（不跳回、不先蹦到位）'), Math.abs(dragged - (held + 12)) <= 2, `held ${held} dragged ${dragged}`)
        await page.mouse.up()
        await page.waitForTimeout(600)
        await page.evaluate(() => document.documentElement.style.removeProperty('--eqb-docked-sheet-rise'))
      }
      // 22b. 松手以后：拖一点弹回原处，不先掉下去再升一遍；往下拖走，滑出去就没了，不弹回来再沉一遍。
      for (const [what, dy] of [['拖一点松手', 14], ['拖走', 150]]) {
        await page.evaluate(() => window.__select(true))
        await page.waitForTimeout(500)
        const at = await page.evaluate(() => { const r = document.querySelector('.eqb-docked-sheet:not(.eqb-docked-sheet--ghost) .eqb-docked-sheet-handle').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })
        const rest = await page.evaluate(() => document.querySelector('.eqb-docked-sheet').getBoundingClientRect().top)
        await page.mouse.move(at.x, at.y)
        await page.mouse.down()
        for (let i = 1; i <= 6; i += 1) { await page.mouse.move(at.x, at.y + dy * i / 6); await page.waitForTimeout(30) }
        await page.waitForTimeout(180)
        await page.evaluate(() => {
          window.__release = []
          const t0 = performance.now()
          const f = () => {
            window.__release.push([...document.querySelectorAll('.eqb-docked-sheet')].map(e => ({ y: Math.round(e.getBoundingClientRect().top), ghost: e.classList.contains('eqb-docked-sheet--ghost') })))
            if (performance.now() - t0 < 900) requestAnimationFrame(f)
          }
          requestAnimationFrame(f)
        })
        await page.mouse.up()
        await page.waitForTimeout(1000)
        const frames = await page.evaluate(() => window.__release)
        const ys = frames.filter(f => f.length).map(f => f[0].y)
        const trace = ys.join(',')
        if (what === '拖走') check(label('往下拖走：一路滑出去就没了，不弹回来再沉一遍'), monotonic(ys, 1) && frames.every(f => f.every(e => !e.ghost)) && frames.at(-1).length === 0, trace)
        else check(label('拖一点松手：回到原处，不先掉下去再升一遍'), monotonic(ys, -1) && Math.abs(ys.at(-1) - rest) <= 1, `rest ${rest} · ${trace}`)
      }
      await page.evaluate(() => window.__select(true))
      await page.waitForTimeout(400)
      await checkDraftSheetLifecycle(page, engine, reduced, label)
      check(label('没有页面错误'), errors.length === 0, errors.join(' | '))
      await ctx.close()
    }
  } finally {
    await browser.close()
  }
}

// 看层级（位置数字查不出谁盖着谁）：每帧在几个点上 elementFromPoint，记下最上面那层是哪块。
// 替身点不到（pointer-events none + inert），量的那一下临时放开再还原。
async function layerFrames(page, act, ms) {
  return page.evaluate(async ({ act, ms }) => {
    const name = (el) => !el ? null : el.closest('.eqb-docked-sheet--ghost') ? 'ghost' : el.closest('.eqb-docked-sheet') ? (el.closest('.draft-phone-sheet') ? 'action' : 'sheet')
      : el.closest('.eqb-bottom-tabs') ? 'tabs' : 'page'
    const read = () => {
      const ghost = document.querySelector('.eqb-docked-sheet--ghost')
      if (ghost) { ghost.style.pointerEvents = 'auto'; ghost.inert = false }
      const sheet = document.querySelector('.eqb-docked-sheet:not(.eqb-docked-sheet--ghost)')
      const x = innerWidth / 2
      const at = (y) => (y >= 0 && y < innerHeight ? name(document.elementFromPoint(x, y)) : null)
      const g = ghost?.getBoundingClientRect().top
      const sh = sheet?.getBoundingClientRect().top
      const out = { g, sh, belowGhost: g !== undefined ? at(g + 6) : null, belowSheet: sh !== undefined ? at(sh + 6) : null, bottom: at(innerHeight - 20) }
      if (ghost) { ghost.style.pointerEvents = ''; ghost.inert = true }
      return out
    }
    const frames = []
    const t0 = performance.now()
    new Function(act)()
    await new Promise((done) => { const f = () => { frames.push({ t: Math.round(performance.now() - t0), ...read() }); if (performance.now() - t0 < ms) requestAnimationFrame(f); else done() }; requestAnimationFrame(f) })
    return frames
  }, { act, ms })
}

const innerHeightOf = () => 664
// 24–27. 面板的换内容、换篇、退场、换档（Fable 12-12 10:40 PT 第一轮验收）。
async function checkDraftSheetLifecycle(page, engine, reduced, label) {
  const settle = async () => { await page.waitForTimeout(450); await waitNoGhost(page) }
  await page.evaluate(() => { window.__swap(false); window.__select(false) })
  await settle()
  await page.evaluate(() => window.__select(true))
  await settle()
  // 24. 操作面板开着点另一行：面板不动，只换字（不卸不挂、不留替身）。
  const swapRow = await watchSheet(page, { sheet: SHEET, ghost: GHOST }, 300, "window.__item('完形 B')")
  const ys = new Set(swapRow.frames.map(f => f.o.sheet?.y))
  check(label('点另一行：面板 0 位移，只换字'), ys.size === 1 && !ys.has(undefined) && swapRow.frames.every(f => !f.o.ghost)
    && await page.evaluate(() => document.querySelector('.eqb-docked-sheet').textContent.includes('完形 B')), [...ys].join(','))
  // 25. 换篇：旧的操作面板原地垫着，等换篇面板盖住再拿掉，中间不露出后面的列表。
  const oldTop = await page.evaluate(() => document.querySelector('.eqb-docked-sheet').getBoundingClientRect().top)
  if (reduced) {
    const fade = await seekSample(page, 'window.__swap(true)', SHEET, 'eqb-docked-sheet-enter', 'op', [], GHOST)
    check(label('换篇：旧面板垫在下面不动，新面板淡入盖上后才拿掉'), Boolean(fade) && fade.extras.every(y => y === oldTop) && fade.extraAfter === false,
      fade ? `${fade.extras.join(',')} after ${fade.extraAfter}` : 'no animation')
  } else {
    if (engine === 'chromium') {
      const run = await watchSheet(page, { sheet: SHEET, ghost: GHOST }, 700, 'window.__swap(true)')
      const bare = run.frames.filter(f => !(f.o.ghost && f.o.ghost.y === oldTop) && !(f.o.sheet && f.o.sheet.y <= oldTop + 0.5))
      check(label('换篇真帧：每一帧旧面板那块不是旧面板就是新面板（不露出后面）'), bare.length === 0,
        bare.slice(0, 3).map(f => `${Math.round(f.t)}ms g${f.o.ghost?.y} s${f.o.sheet?.y}`).join(' ') || `${run.frames.length} 帧`)
      check(label('换篇真帧：新面板升完后旧面板拿掉'), !run.frames.at(-1).o.ghost)
      // 画面层级：换篇面板升起的每一帧都在旧操作面板和底部标签前面；落定前后底部那条一直是它（不从标签一帧变成面板）。
      await page.evaluate(() => window.__swap(false))
      await settle()
      await page.evaluate(() => window.__select(true))
      await settle()
      const layers = await layerFrames(page, 'window.__swap(true)', 600)
      const covering = layers.filter(f => f.sh !== undefined && f.sh < innerHeightOf(layers) - 30)
      check(label('换篇层级：升起每一帧新面板在旧面板和底部标签前面'), layers.filter(f => f.belowSheet).every(f => f.belowSheet === 'sheet'),
        layers.filter(f => f.belowSheet && f.belowSheet !== 'sheet').slice(0, 3).map(f => `${f.t}ms ${f.belowSheet}`).join(' '))
      check(label('换篇层级：新面板盖到底部后，底部那条每帧都是新面板（落定不跳层）'), covering.length > 3 && covering.every(f => f.bottom === 'sheet'),
        covering.map(f => f.bottom).join(','))
      await page.evaluate(() => window.__swap(false))
      await settle()
      await page.evaluate(() => window.__select(true))
      await settle()
    }
    const seek = await seekSample(page, 'window.__swap(true)', SHEET, 'eqb-docked-sheet-enter', 'y', [], GHOST)
    const holes = seek ? seek.series.filter((y, i) => !(seek.extras[i] === oldTop) && !(y <= oldTop + 0.5)).length : -1
    check(label('换篇拨时间：旧面板原地不动、每格都被盖着，升完才拿掉'), Boolean(seek) && holes === 0 && seek.extraAfter === false,
      seek ? `holes ${holes} ghost ${[...new Set(seek.extras)].join('/')} after ${seek.extraAfter}` : 'no animation')
  }
  await page.waitForTimeout(300)
  // 25b. 关换篇回到操作面板：操作面板原地不升，垫在下沉的换篇面板下面（一次只一个主动作）。
  if (!reduced) {
    const restTop = oldTop
    const run = engine === 'chromium' ? await watchSheet(page, { sheet: SHEET, ghost: GHOST }, 500, 'window.__unswap()') : null
    if (run) {
      // 画面层级：换篇面板沉下去时，它还盖着的地方看不到操作面板和标签（它在最上面）；它让开的地方操作面板已在原位。
      await settle()
      await page.evaluate(() => window.__swap(true))
      await settle()
      const layers = await layerFrames(page, 'window.__unswap()', 500)
      const sinking = layers.filter(f => f.g !== undefined)
      check(label('关换篇层级：下沉每一帧换篇面板在操作面板和标签前面'), sinking.length >= 3 && sinking.every(f => f.belowGhost === 'ghost' || f.g >= 658),
        sinking.map(f => `${Math.round(f.g)}:${f.belowGhost}`).join(' '))
      check(label('关换篇层级：让开的地方操作面板已在原位（没有升起）'), sinking.filter(f => f.g > restTop + 10).every(f => f.belowSheet === 'action' && Math.round(f.sh) === Math.round(restTop)),
        sinking.map(f => `${Math.round(f.sh)}:${f.belowSheet}`).join(' '))
      const sheetYs = run.frames.slice(1).map(f => f.o.sheet?.y).filter(v => v !== undefined)
      const ghostYs = run.frames.slice(1).map(f => f.o.ghost?.y).filter(v => v !== undefined)
      check(label('关换篇真帧：操作面板全程原位不动，换篇面板单调下沉'), sheetYs.length > 3 && sheetYs.every(y => y === restTop) && ghostYs.length >= 3 && monotonic(ghostYs, 1) && !run.frames.at(-1).o.ghost,
        `sheet ${[...new Set(sheetYs)].join('/')} ghost ${ghostYs.map(Math.round).join(',')}`)
    } else {
      const seek = await seekSample(page, 'window.__unswap()', GHOST, 'eqb-docked-sheet-leave', 'y', ['eqb-docked-sheet-enter'], SHEET)
      check(label('关换篇拨时间：操作面板不升（没有升起动画）、原位不动，换篇面板单调下沉'), Boolean(seek) && seek.together['eqb-docked-sheet-enter'] === false
        && seek.extras.every(y => y === restTop) && monotonic(seek.series, 1), seek ? `${[...new Set(seek.extras)].join('/')} · ${seek.series.map(Math.round).join(',')}` : 'no animation')
    }
    await settle()
    await page.evaluate(() => window.__swap(true))
    await settle()
  }
  // 27. 换档：全屏 → 收起 → 半屏，用 translate 走过去（收起档是 auto 高），往下收时正文一直画着。
  if (!reduced) {
    const down = await seekSample(page, "window.__snap('peek')", SHEET, 'eqb-docked-sheet-snap', 'y')
    const v = down && sinkVerdict(down.series, 0)
    check(label('换档 全屏→收起：连续往下、步长递减、至少 8 个位置'), Boolean(v) && v.monotonic && v.decreasing && v.distinct >= 8,
      down ? down.series.map(Math.round).join(',') : 'no animation')
    await page.waitForTimeout(200)
    const up = await seekSample(page, "window.__snap('half')", SHEET, 'eqb-docked-sheet-snap', 'y')
    checkRise(label, seekRise(up), '换档 收起→半屏')
    await page.waitForTimeout(200)
  } else {
    await page.evaluate(() => window.__snap('peek'))
    await page.waitForTimeout(100)
    const h = await page.evaluate(() => document.querySelector('.eqb-docked-sheet').getAnimations().length)
    check(label('换档（减少动态效果）：直接到位、不演'), h === 0)
    await page.evaluate(() => window.__snap('half'))
    await page.waitForTimeout(100)
  }
  // 26. 退场：关掉换篇（半屏）沉到底边下面再拿掉；减少动态效果时 120ms 淡出。
  if (reduced) {
    const fade = await seekSample(page, 'window.__swap(false)', GHOST, 'eqb-docked-sheet-leave', 'op', [], GHOST)
    check(label('关面板：原地淡出、走完才拿掉'), Boolean(fade) && fade.series[0] === 1 && fade.series.at(-1) === 0 && monotonic(fade.series, -1) && fade.extraAfter === false,
      fade ? fade.series.map(v => v.toFixed(2)).join(',') : 'no animation')
  } else {
    checkSink(label, await seekSample(page, 'window.__swap(false)', GHOST, 'eqb-docked-sheet-leave', 'y', [], GHOST), '关半屏面板拨时间')
    await settle()
    await page.evaluate(() => window.__select(true))
    await settle()
    checkSink(label, await seekSample(page, 'window.__select(false)', GHOST, 'eqb-docked-sheet-leave', 'y', [], GHOST), '取消选中拨时间')
    await settle()
    if (engine === 'chromium') {
      await page.evaluate(() => window.__select(true))
      await settle()
      const run = await watchSheet(page, { ghost: GHOST }, 500, 'window.__select(false)')
      const seen = run.frames.filter(f => f.o.ghost)
      check(label('取消选中真帧：整块沉下去才拿掉'), seen.length >= 3 && seen.at(-1).o.ghost.y - seen[0].o.ghost.y >= seen[0].o.ghost.h - 12, seen.map(f => Math.round(f.o.ghost.y)).join(','))
      await settle()
      // 沉到一半又选中：新面板从替身现在的位置接着升，不回到底边重来。
      await page.evaluate(() => window.__select(true))
      await settle()
      const rest = await page.evaluate(() => document.querySelector('.eqb-docked-sheet').getBoundingClientRect().top)
      const again = await watchSheet(page, { sheet: SHEET, ghost: GHOST }, 600, 'window.__select(false); setTimeout(() => window.__select(true), 70)')
      // 找「没有面板之后第一次又有」的那帧。
      const firstNew = again.frames.findIndex((f, i) => i > 0 && f.o.sheet && !again.frames[i - 1].o.sheet)
      const lastGhost = again.frames.slice(0, firstNew).filter(f => f.o.ghost).at(-1)?.o.ghost.y
      const ys = again.frames.slice(firstNew).map(f => f.o.sheet?.y).filter(v => v !== undefined)
      check(label('沉到一半又选中：从当时的位置接着升（不跳回底边）'), firstNew > 0 && lastGhost !== undefined && ys[0] <= lastGhost + 1 && ys[0] > rest + 2
        && monotonic(ys, -1) && ys.at(-1) === rest && !again.frames.at(-1).o.ghost, `ghost ${lastGhost} → ${ys.map(Math.round).join(',')} rest ${rest}`)
      await settle()
    }
  }
  await page.evaluate(() => { window.__swap(false); window.__select(false) })
  await settle()
}

// 30. 草稿卷换缩放档（BUB-508「让草稿卷换缩放档不跳」）：真 React 草稿卷 + 合成接口（和 verify-draft-form-flip 一样的搭法），
// 6 页卷面。不藏滚动条的 Chromium 1470×801（Owner 的窗口）、A4 和 A3 各一遍，再加手机 390 双击和减少动态效果。
// 每一帧（rAF）记纸（预览 iframe）的框、定点（屏幕上纵 1/3、纸栏横中间那一点下面的卷面内容）、视图条/页轨/操作带/两边面板。
async function checkDraftZoom() {
  const { createServer: createVite } = await import('../app/node_modules/vite/dist/node/index.js')
  const vite = await createVite({
    root: path.join(rootDir, 'app'), logLevel: 'error', server: { port: 0, host: '127.0.0.1' },
    plugins: [{
      name: 'site-transitions-draft-zoom', enforce: 'pre',
      configureServer(server) {
        server.middlewares.use('/site-transitions-draft-zoom', async (req, res, next) => {
          if (req.url.includes('?')) return next()
          res.setHeader('content-type', 'text/html')
          res.end(await server.transformIndexHtml('/site-transitions-draft-zoom', `<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script type="module">
            import React from 'react';
            import { createRoot } from 'react-dom/client';
            import '/src/index.css';
            import '/src/App.css';
            import { DraftPaperWorkbench } from '/src/features/draft-paper/DraftPaperWorkbench.tsx';
            history.replaceState(null, '', location.pathname + '?surface=print');
            createRoot(document.getElementById('root')).render(React.createElement(DraftPaperWorkbench, {
              draftPaperId: 'Z', onBackToWorkbench() {}, shellNav: { user: null, onLogout() {} }, questionGroupById: new Map() }));
          </script>`))
        })
      },
    }],
  })
  await vite.listen()
  const url = `http://127.0.0.1:${vite.httpServer.address().port}/site-transitions-draft-zoom`
  const browser = await chromium.launch({ headless: true, channel: 'chromium', ignoreDefaultArgs: ['--hide-scrollbars'] })
  const shown = 'iframe[title="草稿卷 A4 预览"]'
  const open = async ({ form = 'a4', phone = false, reduced = false }) => {
    const ctx = await browser.newContext(phone
      ? { viewport: { width: 390, height: 664 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, reducedMotion: reduced ? 'reduce' : 'no-preference' }
      : { viewport: { width: 1470, height: 801 }, reducedMotion: reduced ? 'reduce' : 'no-preference' })
    const page = await ctx.newPage()
    page.setDefaultTimeout(15_000)
    page.setDefaultNavigationTimeout(60_000) // 冷启动第一次开页要现编译，机器忙时不止几秒（BUB-764）
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    const item = (i) => ({ id: `Z-${i}`, draftPaperId: 'Z', groupId: `group-Z-${i}`, orderIndex: i, pageBreakBefore: false, printReady: true, groupMissing: false,
      questionGroup: { id: `group-Z-${i}`, title: `Group Z ${i}`, groupType: 'reading', questionCount: 1 } })
    const draft = { id: 'Z', title: 'Draft Z', items: Array.from({ length: 12 }, (_, i) => item(i + 1)), itemCount: 12, totalQuestions: 12, printForm: form, printHtml: '', studentLabel: null }
    const html = () => {
      const ids = draft.items.map((i) => i.groupId)
      const pages = []
      for (let i = 0; i < ids.length; i += 2) pages.push(ids.slice(i, i + 2))
      return `<!DOCTYPE html><html><head><style>.question-group{font:16px/1.5 serif;color:#222}</style></head><body><div class="pages">${pages.map((g, p) => `
        <div class="preview-page" style="width:794px;height:1123px;padding-top:60px;box-sizing:border-box">
          ${g.map((id) => `<section class="question-group" data-group-id="${id}" style="height:420px;margin:0 72px 40px"><b>${id} · p${p + 1}</b> ${'The quick brown fox jumps over the lazy dog. '.repeat(22)}</section>`).join('')}
        </div>`).join('')}</div></body></html>`
    }
    await page.route('**/api/**', async (route) => {
      const request = route.request()
      const pathname = new URL(request.url()).pathname
      const method = request.method()
      const json = (value) => route.fulfill({ json: value })
      if (method === 'PATCH' && pathname === '/api/draft-papers/Z') {
        const body = request.postDataJSON()
        if (body.printForm) draft.printForm = body.printForm
        return json({ draftPaper: structuredClone(draft) })
      }
      if (method !== 'GET') return route.fulfill({ status: 500, json: { error: `unexpected ${method} ${pathname}` } })
      if (pathname === '/api/draft-papers') return json({ draftPapers: [draft] })
      if (pathname.endsWith('/pagination')) return json({ paginatedHtml: html(), pageCount: 6, pageBreakSuggestions: [] })
      return json({ draftPaper: structuredClone(draft) })
    })
    await page.goto(url)
    await page.frameLocator(shown).locator('[data-group-id="group-Z-2"]').waitFor()
    await page.waitForTimeout(1200)
    if (phone) {
      await page.evaluate(() => [...document.querySelectorAll('[role="tab"]')].find((b) => b.textContent.includes('卷面'))?.click())
      await page.waitForTimeout(800)
    }
    return { page, ctx, errors }
  }
  // 量一次换档：动作前装 rAF 采样器，定点记成卷面里的坐标（iframe 自己的 px），每帧换回屏幕坐标看偏了多少。
  // cpu（mainThreadCpu）给了就顺带量动作那一下花的主线程开销。
  const measure = async (page, action, ms = 1000, focus = null, cpu = null) => {
    await page.evaluate(({ sel, focus }) => {
      const frame = () => document.querySelector(sel)
      const f = frame()
      const box = f.getBoundingClientRect()
      const unit = box.width / f.offsetWidth
      const col = document.querySelector('.draft-paper-col').getBoundingClientRect()
      const fx = focus?.x ?? (Math.max(col.left, 0) + Math.min(col.right, innerWidth)) / 2
      const fy = focus?.y ?? Math.max(12 + 44 + 24, Math.round(innerHeight / 3))
      const z = (window.__zoomProbe = { frames: [], stop: false, fx, fy, nx: (fx - box.left) / unit, ny: (fy - box.top) / unit, t0: performance.now(), inputAt: null })
      // 动作落到页面上的那一刻。从脚本发动作算起会把脚本和页面之间传话的时间也算进去，机器一忙就误红（12-23 两次，118、122ms）。
      for (const type of ['click', 'keydown', 'touchend']) addEventListener(type, (event) => { z.inputAt ??= event.timeStamp - z.t0 }, { capture: true, once: true })
      const r = (q) => { const el = document.querySelector(q); if (!el) return null; const b = el.getBoundingClientRect(); return [b.x, b.y, b.width, b.height] }
      const snap = (ft) => {
        if (z.stop) return
        const g = frame()
        const b = g.getBoundingClientRect()
        const u = b.width / g.offsetWidth
        z.frames.push({ t: performance.now() - z.t0, ft, sy: scrollY, sh: document.documentElement.scrollHeight,
          current: document.querySelector('.draft-page-rail-face.is-current')?.textContent ?? null,
          pageText: document.querySelector('.eqb-view-dock-page')?.textContent ?? null, frame: [b.left, b.top, b.width, b.height], fp: [b.left + z.nx * u, b.top + z.ny * u],
          travelling: Boolean(document.querySelector('.draft-preview-desk.is-zoom-travelling')),
          opacity: [...g.contentDocument.querySelectorAll('.a3-face, .preview-page:not(.a3-face .preview-page)')].map((e) => e.style.opacity),
          chrome: { dock: r('.eqb-view-dock'), rail: r('.draft-page-rail'), band: r('.draft-band'), tools: r('.draft-object-toolbar'), side: r('.draft-side-panel'), structure: r('.draft-structure-panel'), tabs: r('.eqb-bottom-tabs') } })
        requestAnimationFrame(snap)
      }
      requestAnimationFrame(snap)
    }, { sel: shown, focus })
    await page.waitForTimeout(60)
    const t = await page.evaluate(() => performance.now() - window.__zoomProbe.t0)
    const spent = cpu ? (await spend(cpu, action)).spent : (await action(), null)
    await page.waitForTimeout(ms)
    // 起步晚了落定也晚：等走位结束满 340ms 再收，不然「落定后不动」的样本不够长。从走位结束算，不从最后一次挪动算，
    // 不然落定之后又挪一下会被当成刚落定。
    await page.waitForFunction(() => {
      const { frames } = window.__zoomProbe
      const last = frames.findLastIndex((f) => f.travelling)
      return last < 0 || (last + 1 < frames.length && frames.at(-1).t - frames[last + 1].t > 340)
    }, null, { timeout: 5000 }).catch(() => {})
    const probe = await page.evaluate(() => { window.__zoomProbe.stop = true; return window.__zoomProbe })
    const cost = cpu ? await cpu.cost(spent) : null
    const before = probe.frames.filter((f) => f.t <= t).at(-1)
    // 动作从脚本发到页面要一点时间：开头和动作前一模一样的帧是还没点下的，不算。
    const same = (f) => f.sy === before.sy && f.sh === before.sh && JSON.stringify(f.frame) === JSON.stringify(before.frame) && f.current === before.current && f.pageText === before.pageText
    const firstChange = probe.frames.findIndex((f) => f.t > t && !same(f))
    const after = probe.frames.filter((f, i) => f.t > t && (firstChange < 0 || i >= firstChange))
    const end = after.at(-1)
    const widths = [before.frame[2], ...after.map((f) => f.frame[2])]
    const total = Math.abs(end.frame[2] - before.frame[2])
    // 量步幅的起点取第一次变化的前一帧（位置和 before 一样），不取 before：中间空等的时间会把第一步的上限放宽。
    const paced = [probe.frames[probe.frames.indexOf(after[0]) - 1], ...after]
    const pace = steepestStep(paced.map((f) => ({ v: f.frame[2], ft: f.ft })))
    let step = 0
    let monotonic = true
    for (let i = 1; i < widths.length; i += 1) {
      const d = widths[i] - widths[i - 1]
      step = Math.max(step, Math.abs(d))
      if (Math.abs(d) > 0.05 && Math.sign(d) !== Math.sign(end.frame[2] - before.frame[2])) monotonic = false
    }
    const moved = after.find((f) => JSON.stringify(f.frame) !== JSON.stringify(before.frame))
    // 起步：动作后第一帧画的是起点（走位进度 0），之后每帧都在走；看第一次挪动离动作落到页面上多久、是第几帧。
    const inputAt = probe.inputAt ?? t
    const firstMs = moved ? Math.round(moved.t - inputAt) : Infinity
    const firstFrames = moved ? probe.frames.filter((f) => f.t > inputAt && f.t <= moved.t).length : Infinity
    const lastMove = after.findLastIndex((f, i) => i > 0 && JSON.stringify(f.frame) !== JSON.stringify(after[i - 1].frame))
    const lastTravel = after.findLastIndex((f) => f.travelling)
    const landed = after.slice(lastTravel >= 0 ? lastTravel + 1 : Math.max(lastMove, 0))
    const still = landed.length > 0 && landed.every((f) => f.frame.every((v, i) => Math.abs(v - end.frame[i]) < 0.01) && f.sy === end.sy)
    const deviation = Math.max(...after.map((f) => Math.hypot(f.fp[0] - probe.fx, f.fp[1] - probe.fy)))
    const chrome = {}
    for (const key of Object.keys(before.chrome)) {
      let m = 0
      for (const f of after) if (before.chrome[key] && f.chrome[key]) m = Math.max(m, ...f.chrome[key].map((v, i) => Math.abs(v - before.chrome[key][i])))
      chrome[key] = Math.round(m * 100) / 100
    }
    // 工具条横着挪得匀不匀（A3 纸中线要挪时用）；没挪是 null。
    const toolsX = paced.filter((f) => f.chrome.tools).map((f) => ({ v: f.chrome.tools[0], ft: f.ft }))
    const toolsPace = toolsX.length && Math.abs(toolsX.at(-1).v - toolsX[0].v) > 0.5 ? steepestStep(toolsX) : null
    return { travelled: lastTravel >= 0, wheelAt: probe.wheelAt, toolsPace, before, after, end, total, stepShare: total ? step / total : 0, smooth: pace.smooth, monotonic, firstMs, firstFrames, cost, moves: after.filter((f, i) => JSON.stringify(f.frame) !== JSON.stringify((after[i - 1] ?? before).frame)).length,
      still, landedMs: lastMove >= 0 ? Math.round(after[lastMove].t - t) : 0, deviation, chrome, ms: landed.length ? Math.round(after.at(-1).t - landed[0].t) : 0 }
  }
  const button = (page, name) => page.evaluate((name) => [...document.querySelectorAll('.eqb-view-dock button')]
    .find((b) => b.textContent.trim() === name || b.getAttribute('aria-label')?.startsWith(name)).click(), name)
  // 落定以后才知道的东西从点下那帧就是终值：文档可滚高度（滚动条滑块只变一次）、页轨的当前面、视图条「第 n 页」。
  const finalFromStart = (m) => m.after.every((f) => f.sh === m.end.sh && f.current === m.end.current && f.pageText === m.end.pageText)
  const finalBrief = (m) => JSON.stringify([...new Set(m.after.map((f) => `${f.sh}|${f.current}|${f.pageText}`))].slice(0, 4))
  const chromeStill = (m, except = []) => Object.entries(m.chrome).every(([key, v]) => except.includes(key) || v <= 0.5)
  const brief = (m) => JSON.stringify({ first: m.firstMs, frames: m.firstFrames, cost: m.cost, moves: m.moves, step: Math.round(m.stepShare * 100), monotonic: m.monotonic, dev: Math.round(m.deviation * 100) / 100, still: m.still, landed: m.landedMs, chrome: m.chrome, sy: [m.before.sy, m.end.sy] })
  try {
    for (const form of ['a4', 'a3']) {
      const { page, ctx, errors } = await open({ form })
      const label = (name) => `草稿卷换缩放档 ${form.toUpperCase()}（常显滚动条 1470×801）：${name}`
      await page.evaluate(() => scrollTo(0, 1500))
      await page.waitForTimeout(400)
      // 选中一组：操作带里那条工具（看得见的那条，不是外层带子）也要每帧不动（Fable 12-13 第一轮：A4 第一帧横跳 120–200px）。
      await page.evaluate((sel) => document.querySelector(sel).contentDocument.querySelector('[data-group-id="group-Z-4"]').click(), shown)
      await page.waitForTimeout(600)
      check(label('选中一组，操作带出现工具条'), await page.locator('.draft-object-toolbar').count() === 1)
      const cpu = await mainThreadCpu(page)
      for (const [from, to] of [['适合页宽', '整页'], ['整页', '适合页宽'], ['适合页宽', '放大'], ['放大', '适合页宽']]) {
        const name = `${from} → ${to === '放大' ? '+' : to}`
        // 起步过了 100ms 就回到出发的档再量，最多 3 次，和 quickest 一样。
        const tries = []
        const all = []
        for (let i = 0; i < 3; i += 1) {
          if (i > 0) { await button(page, from); await page.waitForTimeout(900) }
          const m = await measure(page, () => button(page, to), 1000, null, cpu)
          all.push(m)
          tries.push({ ms: m.firstMs, frames: m.firstFrames, cost: m.cost })
          if (m.firstMs < 100) break
        }
        const m = all.at(-1)
        console.log(`  ${label(name)} ${showTries(tries)}`)
        check(label(`${name} 100ms 内起步、连续走（最快一帧 ≤ 全程 15%）、单调`), respondsFast(tries) && all.every((m) => m.moves >= 8 && m.smooth && m.monotonic), `${showTries(tries)} ${all.map(brief).join(' ')}`)
        check(label(`${name} 定点每一帧偏差 ≤ 1px`), all.every((m) => m.deviation <= 1), all.map(brief).join(' '))
        check(label(`${name} 落定后不再动（≥ 300ms）`), all.every((m) => m.travelled && m.still && m.ms >= 300), all.map(brief).join(' '))
        check(label(`${name} 视图条、页轨、操作带（含工具条）、两边面板每一帧不动`), all.every((m) => chromeStill(m)), all.map(brief).join(' '))
        check(label(`${name} 文档高度、页轨当前面、视图条页码从点下那帧就是落定值`), all.every(finalFromStart), all.map(finalBrief).join(' '))
        check(label(`${name} 走大位移档（≥ 450ms 才落定）`), m.landedMs >= 450, brief(m))
        // A4 六页：适合页宽时屏幕上一两页，整页时多露出来的页随纸淡入（A3 三面这里本来就都看得见，不量）。
        if (to === '整页' && from === '适合页宽' && form === 'a4') {
          const faded = m.after.some((f) => f.opacity.some((o) => o !== '' && Number(o) < 1)) && m.end.opacity.every((o) => o === '')
          check(label(`${name} 新露出来的页随纸淡入，落定后不留透明度`), faded, JSON.stringify(m.after.slice(0, 3).map((f) => f.opacity)))
        }
      }
      // 来回一次（适合页宽 → 整页 → 适合页宽），没滚过：滚动回到出发处 ≤ 1px。
      const start = await page.evaluate(() => scrollY)
      await button(page, '整页')
      await page.waitForTimeout(900)
      await button(page, '适合页宽')
      await page.waitForTimeout(900)
      check(label('来回一次滚动回到出发处 ≤ 1px'), Math.abs(await page.evaluate(() => scrollY) - start) <= 1, `${start} → ${await page.evaluate(() => scrollY)}`)
      // 连点三下 +：落在最后一档，落定后不动、定点不丢。
      const zoomOf = () => page.evaluate(() => document.querySelector('.eqb-view-dock button[aria-label^="放大"]').getAttribute('aria-label'))
      const labels = []
      const triple = await measure(page, async () => {
        for (let i = 0; i < 3; i += 1) {
          if (i) await page.waitForTimeout(120)
          await button(page, '放大')
          labels.push(await zoomOf())
        }
      }, 1400)
      const zoomLabel = await zoomOf()
      check(label('连点三下 + 落在最后一档、连续走、落定不动'), new Set(labels).size === 3 && zoomLabel === labels[2] && triple.monotonic && triple.still && triple.deviation <= 1 && chromeStill(triple), `${labels.join(' / ')} → ${zoomLabel} ${brief(triple)}`)
      // 走到一半滚轮：走位马上收尾（落到终点），滚动交还给人。
      const wheelOnce = () => measure(page, async () => {
        await button(page, '适合页宽')
        await page.waitForTimeout(150)
        await page.mouse.move(700, 400)
        await page.evaluate((sel) => {
          const z = window.__zoomProbe
          for (const target of [window, document.querySelector(sel).contentWindow]) target.addEventListener('wheel', () => { z.wheelAt ??= performance.now() - z.t0 }, { capture: true, once: true })
        }, shown)
        await page.mouse.wheel(0, 40)
      }, 900)
      // 滚轮要落在走到一半的时候；机器忙、传话太慢，滚轮到时已经走完了，就退回整页再来一次。
      const midway = (m) => Boolean(m.after.findLast((f) => f.t < m.wheelAt)?.travelling)
      let wheel = await wheelOnce()
      for (let i = 0; i < 2 && !midway(wheel); i += 1) { await button(page, '整页'); await page.waitForTimeout(900); wheel = await wheelOnce() }
      // 从滚轮落到页面上算起数帧，不看毫秒。
      const stopAt = wheel.after.filter((f) => f.t > wheel.wheelAt).findIndex((f) => !f.travelling)
      check(label('走到一半滚轮：马上落到终点、不再走'), stopAt >= 0 && stopAt <= 2 && midway(wheel) && wheel.end.sy !== wheel.before.sy, `滚轮后第 ${stopAt + 1} 帧 ${brief(wheel)}`)
      // 键盘 + −：直接到，一帧。
      const key = await measure(page, () => page.keyboard.press('Equal'), 700)
      check(label('键盘 + 直接到（一帧）、定点不丢'), key.moves === 1 && key.deviation <= 1, brief(key))
      await page.keyboard.press('Minus')
      await page.waitForTimeout(400)
      if (form === 'a3') {
        // 纸比纸栏宽（横着能滚）→ 适合页宽：纸栏外原来看不见的那截纸不冒出来盖住页轨，操作带不跳。
        await button(page, '放大')
        await page.waitForTimeout(900)
        const wide = await measure(page, () => button(page, '适合页宽'))
        check(label('纸比纸栏宽 → 适合页宽：页轨、操作带每一帧不动，定点不丢'), chromeStill(wide) && wide.deviation <= 1 && wide.still, brief(wide))
      }
      // 页面顶上（刚打开草稿卷就换档，最常见的起点）：操作带、页轨还没吸顶，滚动纠正会带着它们挪 → 不滚，以纸的上边为定点。
      await page.evaluate(() => scrollTo(0, 0))
      await page.waitForTimeout(400)
      // A3 这里每一对都跨「纸比纸栏宽」⇄「不宽」（is-wide）：纸栏横滚和走位起点要对上，第一帧不横跳。
      for (const to of ['整页', '100%', '整页', '放大', '适合页宽', '100%', '适合页宽']) {
        const m = await measure(page, () => button(page, to))
        const topStill = m.after.every((f) => Math.abs(f.frame[1] - m.before.frame[1]) < 0.5 && f.sy === m.before.sy)
        // A3 纸中线真要挪时（纸比纸栏宽 ⇄ 不宽），工具条横着跟纸同一段走位过去（Fable 12-13 允许），只要求连续。
        const shifts = (form === 'a3' && m.toolsPace) ? m.toolsPace.smooth : m.chrome.tools <= 0.5
        check(label(`页面顶上换到「${to}」：不滚、纸的上边每帧不动、纸以外每帧不动、连续走完`), topStill && chromeStill(m, ['tools']) && shifts && m.monotonic && m.still, `${brief(m)} tools ${JSON.stringify(m.toolsPace)} ${JSON.stringify([m.before.chrome.tools, ...m.after.filter((f, i) => i % 6 === 0).map((f) => f.chrome.tools)])}`)
      }
      // 页面底部（滚到底）：缩小、放大、来回。纸变矮时滚动落在落定范围里，视图条、页轨不挪；走位期间文档高度就是落定的高度。
      await page.evaluate(() => scrollTo(0, 1e6))
      await page.waitForTimeout(400)
      const bottomStart = await page.evaluate(() => scrollY)
      for (const to of ['整页', '适合页宽', '放大', '适合页宽']) {
        const m = await measure(page, () => button(page, to))
        check(label(`页面底部换到「${to}」：纸以外每帧不动、文档高度和页码从点下那帧就是落定值、连续走完、落定不动`),
          chromeStill(m, ['tools']) && finalFromStart(m) && m.monotonic && m.still && m.smooth, `${brief(m)} ${finalBrief(m)}`)
      }
      check(label('页面底部来回（整页、放大各一次）滚动回到出发处 ≤ 1px'), Math.abs(await page.evaluate(() => scrollY) - bottomStart) <= 1, `${bottomStart} → ${await page.evaluate(() => scrollY)}`)
      await page.evaluate(() => scrollTo(0, 1500))
      await page.waitForTimeout(400)
      // 落定以后 80ms 和 500ms 的整屏画面一样（纸是终态，不是半路换上来的）。选中框落定后按 --motion-state 淡回（Fable 允许），遮掉。
      await page.evaluate(() => document.activeElement?.blur())
      await button(page, '整页')
      await page.waitForFunction(() => !document.querySelector('.draft-preview-desk.is-zoom-travelling'), null, { polling: 'raf' })
      const mask = [page.locator('.draft-selection-ring')]
      await page.waitForTimeout(80)
      const a = await page.screenshot({ mask })
      await page.waitForTimeout(420)
      const b = await page.screenshot({ mask })
      check(label('落定后 80ms 和 500ms 的整屏画面逐像素相同'), a.equals(b))
      await button(page, '适合页宽')
      await page.waitForTimeout(900)
      check(label('没有页面错误'), errors.length === 0, errors.join(' | '))
      await ctx.close()
    }
    {
      // 减少动态效果：一帧到，定点不丢。
      const { page, ctx } = await open({ reduced: true })
      await page.evaluate(() => scrollTo(0, 1500))
      await page.waitForTimeout(400)
      const m = await measure(page, () => button(page, '整页'), 600)
      check('草稿卷换缩放档（减少动态效果）：一帧到、定点不丢、视图条不动', m.moves === 1 && m.deviation <= 1 && chromeStill(m), brief(m))
      await ctx.close()
    }
    {
      // 手机 390：双击放大、再双击回来都走位，以双击处为定点；底部标签不动。双指缩放是跟手，不演（这里不量）。
      const { page, ctx, errors } = await open({ phone: true })
      await page.evaluate(() => scrollTo(0, 600))
      await page.waitForTimeout(400)
      // 两下的时刻写死隔 100ms：产品按触摸事件自己的时刻认双击（300ms 内），真等 80ms 的话，机器一忙就拖过 300ms，成了两次单击（12-24 误红，整段一帧没动）。
      const cdp = await ctx.newCDPSession(page)
      const tap = async () => {
        const t0 = Date.now() / 1000
        for (const [type, after] of [['touchStart', 0], ['touchEnd', 0.02], ['touchStart', 0.1], ['touchEnd', 0.12]]) {
          await cdp.send('Input.dispatchTouchEvent', { type, timestamp: t0 + after, touchPoints: type === 'touchStart' ? [{ x: 195, y: 300 }] : [] })
        }
      }
      for (const step of ['放大', '回来']) {
        const m = await measure(page, tap, 1100, { x: 195, y: 300 })
        check(`草稿卷换缩放档（手机 390）：双击${step}连续走、定点 ≤ 1px、底部标签不动`, m.moves >= 8 && m.monotonic && m.smooth && m.deviation <= 1 && m.still && chromeStill(m), brief(m))
      }
      check('草稿卷换缩放档（手机 390）：没有页面错误', errors.length === 0, errors.join(' | '))
      await ctx.close()
    }
  } finally {
    await browser.close()
    await vite.close()
  }
}

async function main() {
  // 只跑草稿卷换缩放档这一组（本地改缩放时用）：SITE_TRANSITIONS_ONLY=draft-zoom。
  if (process.env.SITE_TRANSITIONS_ONLY === 'draft-zoom') return checkDraftZoom()
  const { dbPath, assets } = seed()
  const distDir = path.join(tempRoot, 'dist')
  const build = spawnSync('node', ['node_modules/vite/bin/vite.js', 'build', '--outDir', distDir, '--emptyOutDir', '--logLevel', 'error'], { cwd: path.join(rootDir, 'app'), stdio: 'inherit' })
  if (build.status !== 0) throw new Error('vite build failed')
  const [apiPort, webPort] = await Promise.all([freePort(), freePort()])
  const origin = `http://127.0.0.1:${webPort}`
  const env = {
    ...process.env, ...checkDataRoots(tempRoot),
    QUESTION_BANK_DB: dbPath,
    USER_DATA_DB: path.join(tempRoot, 'user-data.sqlite'),
    QUESTION_BANK_API_PORT: String(apiPort),
    QUESTION_BANK_PUBLIC_ORIGIN: origin,
    QUESTION_BANK_PAPER_ASSET_ROOT: assets,
    QUESTION_BANK_USER_SPACE_ROOT: path.join(tempRoot, 'user-space'),
    EQB_REVIEW_COMPATIBILITY_TEST_LOCK_ROOT: path.join(tempRoot, 'locks'),
  }
  const created = spawnSync('node', ['scripts/create-user.mjs', '--username', USERNAME, '--password', PASSWORD, '--role', 'owner'], { cwd: rootDir, env, stdio: 'inherit' })
  if (created.status !== 0) throw new Error('create-user failed')
  children.push(spawn('node', ['server/api.mjs'], { cwd: rootDir, env, stdio: ['ignore', 'ignore', 'inherit'] }))
  children.push(spawn('node', ['node_modules/vite/bin/vite.js', 'preview', '--outDir', distDir, '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'],
    { cwd: path.join(rootDir, 'app'), env, stdio: ['ignore', 'ignore', 'inherit'] }))
  await waitForHttp(`http://127.0.0.1:${apiPort}/api/health`).catch(() => waitForHttp(`${origin}/api/question-groups`))
  await waitForHttp(origin)

  const browser = await chromium.launch({ headless: true, channel: 'chromium' })
  try {
    for (const mode of ONLY_PHONE_SHEETS ? [] : ['desk', 'phone']) {
      const ctx = await browser.newContext(mode === 'phone' ? { ...devices['iPhone 13'], deviceScaleFactor: 1 } : { viewport: { width: 1440, height: 900 } })
      // 第一个 JS 是入口；之后的页面块都慢 700ms，让「新页还没能画」这段时间看得见。
      let entry = null
      await ctx.route('**/assets/*.js', async (route) => {
        const url = route.request().url()
        if (entry === null) entry = url
        if (url !== entry) await new Promise(resolve => setTimeout(resolve, CHUNK_DELAY))
        return route.continue()
      })
      const login = await ctx.request.post(`${origin}/api/auth/login`, { data: { username: USERNAME, password: PASSWORD } })
      if (!login.ok()) throw new Error(`login failed: ${login.status()}`)
      const errors = []
      let page = null
      const fresh = async (url) => {
        if (page) await page.close()
        entry = null
        page = await ctx.newPage()
        page.setDefaultTimeout(10_000)
        page.setDefaultNavigationTimeout(60_000) // 冷启动第一次开页要现编译，机器忙时不止几秒（BUB-764）
        page.on('pageerror', e => errors.push(e.message))
        await page.goto(origin + url, { waitUntil: 'networkidle' })
        await page.waitForTimeout(600)
      }
      const label = (name) => `${mode} · ${name}`

      // 1. 首页 → 个人空间（第一次）
      let { run, runs, respond, tries, seen } = await quickest(label('首页 → 个人空间'), async () => {
        await fresh('/')
        const cpu = await mainThreadCpu(page)
        await arm(page, { topbar: 'header.topbar', main: 'main:not([data-page-shell-placeholder])' })
        const { spent } = await spend(cpu, () => page.locator('header.topbar').getByRole('link', { name: '个人空间' }).click())
        const run = await collect(page, 1800)
        return { run, respond: firstResponse(run, 'main'), cost: await cpu.cost(spent) }
      })
      check(label('首页 → 个人空间：顶栏每一帧都在、不动'), runs.every(run => run.after.every(f => sameTopbar(f.o.topbar, run.base.o.topbar))), runs.map(run => describe(run, 'topbar')).join(' || '))
      check(label('首页 → 个人空间：100ms 内有回应'), respondsFast(seen), `first response at ${tries}`)
      check(label('首页 → 个人空间：到了个人空间'), new URL(page.url()).searchParams.get('view') === 'my-space', page.url())
      console.log(`  ${label('首页 → 个人空间')} max frame gap ${run.maxGap}ms`)

      // 2. 个人空间 → 獭獭词典
      await arm(page, { topbar: 'header.topbar' })
      await page.locator('header.topbar').getByRole('link', { name: '獭獭词典' }).click()
      run = await collect(page, 1500)
      check(label('个人空间 → 獭獭词典：顶栏每一帧不动'), run.after.every(f => sameTopbar(f.o.topbar, run.base.o.topbar)), describe(run, 'topbar'))

      // 3. 首页 → 整卷（第一次）
      ;({ run, runs, respond, tries, seen } = await quickest(label('首页 → 整卷'), async () => {
        await fresh('/')
        const cpu = await mainThreadCpu(page)
        await arm(page, { topbar: 'header.topbar', main: 'main:not([data-page-shell-placeholder])' })
        const { spent } = await spend(cpu, () => page.locator('[data-home-section="recent"] .eqb-row-hit').first().click())
        const run = await collect(page, 2500)
        return { run, respond: firstResponse(run, 'main'), cost: await cpu.cost(spent) }
      }))
      check(label('首页 → 整卷：顶栏每一帧都在，上沿不动'), runs.every(run => run.after.every(f => f.o.topbar && f.o.topbar.y === run.base.o.topbar.y)), runs.map(run => describe(run, 'topbar')).join(' || '))
      check(label('首页 → 整卷：100ms 内有回应'), respondsFast(seen), `first response at ${tries}`)
      // 只查最后有没有出来，不限时长：第一次冷开整卷在忙的 CI 上会超过上面采样的 2.5 秒（12-12、12-21 误红）。
      const paperFrom = Date.now()
      check(label('首页 → 整卷：卷面出来了'), await page.locator('.paper-browse-content').first().waitFor({ timeout: 30_000 }).then(() => true, () => false), `30s 内没有卷面，停在 ${page.url()}`)
      if (Date.now() - paperFrom > 100) console.log(`  ${label('首页 → 整卷')}：采样 2.5 秒后又等了 ${Date.now() - paperFrom}ms`)

      // 手机往下读时顶栏收起、往上一划再出来；收多高靠顶栏上的 --paper-chrome-h，只在手机宽写（BUB-588）。
      if (mode === 'phone') {
        const drag = (by) => page.evaluate(async (by) => {
          const shell = document.querySelector('.paper-browse-shell')
          for (let i = 0; i < 15; i += 1) {
            shell.scrollBy(0, by)
            scrollBy(0, by)
            await new Promise(done => setTimeout(done, 30))
          }
          await new Promise(done => setTimeout(done, 500))
          return {
            height: document.querySelector('.paper-browse-page > .topbar').style.getPropertyValue('--paper-chrome-h'),
            topbarBottom: Math.round(document.querySelector('header.topbar').getBoundingClientRect().bottom),
          }
        }, by)
        const down = await drag(60)
        const up = await drag(-20)
        check(label('整卷往下读顶栏收起、往上一划又出来'), parseFloat(down.height) > 0 && down.topbarBottom <= 0 && up.topbarBottom > 0, JSON.stringify({ down, up }))
      }

      // 4. 首页 → 浏览全部
      ;({ run, respond, tries, seen } = await quickest(label('首页 → 浏览全部'), async () => {
        await fresh('/')
        const cpu = await mainThreadCpu(page)
        await arm(page, { stage: '.concierge-stage', main: 'main.workbench' })
        const { spent } = await spend(cpu, () => page.locator('.concierge-browse-entry').click())
        const run = await collect(page, 1200)
        return { run, respond: Math.min(...['stage', 'main'].map(n => firstResponse(run, n) ?? Infinity)), cost: await cpu.cost(spent) }
      }))
      check(label('首页 → 浏览全部：100ms 内有回应'), respondsFast(seen), `first change at ${tries}`)

      // 5. 浏览页点筛选胶囊
      await fresh('/?view=browse')
      await arm(page, { row: '.concierge-paper-row', list: '.concierge-list-surface' })
      await page.locator('.concierge-browse-chip').nth(1).click()
      run = await collect(page, 1200)
      check(label('浏览页点筛选：第一张卷行上沿不动'), run.after.every(f => f.o.row && f.o.row.y === run.base.o.row.y), describe(run, 'row'))
      check(label('浏览页点筛选：列表上沿不动'), run.after.every(f => f.o.list && f.o.list.y === run.base.o.list.y), describe(run, 'list'))

      // 5b. 特色分类第二排（BUB-570）：选「模拟」后出现，逐层点开、收起，卷行和列表上沿都不动
      await fresh('/?view=browse')
      await seriesPapers(page)
      await page.reload({ waitUntil: 'networkidle' })
      await page.waitForTimeout(600)
      const seriesRow = page.getByRole('group', { name: '特色分类' })
      const chip = (name) => seriesRow.getByRole('button', { name, exact: true })
      const rowCount = () => page.locator('.concierge-paper-row').count()
      check(label('特色分类：没选「模拟」时不出现'), await seriesRow.count() === 0)
      const allMocks = PAPER_SERIES.reduce((n, item) => n + (item.children?.length ?? 1), 0)
      const step = async (name, act, verify) => {
        await arm(page, { row: '.concierge-paper-row', list: '.concierge-list-surface' })
        await act()
        const frames = await collect(page, 500)
        check(label(`特色分类 · ${name}：卷行和列表上沿不动`), ['row', 'list'].every(k => frames.after.every(f => f.o[k] && f.o[k].y === frames.base.o[k].y)), describe(frames, 'row'))
        const dividers = await page.locator('.concierge-browse-chip-divider').evaluateAll(els => els.map(el => { const r = el.getBoundingClientRect(); return [r.width, r.height] }))
        check(label(`特色分类 · ${name}：竖线看得见`), dividers.length > 0 && dividers.every(([w, h]) => w >= 1 && h >= 16), JSON.stringify(dividers))
        check(label(`特色分类 · ${name}：结果对`), await verify(), `${await rowCount()} rows, ${page.url()}`)
      }
      const series = () => new URL(page.url()).searchParams.get('f.series')
      const leafCount = (id) => PAPER_SERIES.find(item => item.id === id).children.length
      await step('选「模拟」', () => page.getByRole('button', { name: '模拟', exact: true }).first().click(),
        async () => await seriesRow.count() === 1 && await chip('大市精选').isVisible() && await chip('康德').isVisible() && await rowCount() === allMocks)
      await step('点开「大市精选」', () => chip('大市精选').click(),
        async () => series() === 'city' && !await chip('康德').isVisible() && await chip('温州').isVisible() && await rowCount() === leafCount('city'))
      await step('点「温州」', () => chip('温州').click(), async () => series() === 'city.wenzhou' && await rowCount() === 1)
      await step('再点「温州」退回大市', () => chip('温州').click(), async () => series() === 'city' && await rowCount() === leafCount('city'))
      await step('再点「大市精选」收起', () => chip('大市精选').click(),
        async () => series() === null && await chip('康德').isVisible() && await chip('温州').count() === 0 && await rowCount() === allMocks)
      await step('点开「名校卷」', () => chip('名校卷').click(), async () => await chip('巴蜀').isVisible() && await rowCount() === leafCount('school'))
      await step('回到「真题」', () => page.getByRole('button', { name: '真题', exact: true }).first().click(),
        async () => series() === null && await seriesRow.count() === 0)
      if (mode === 'desk') {
        // 悬停灰底要贴着鼠标下那一枚：点开、收起一类时胶囊换了位置而那一排大小不变，灰底原来停在旧位置（Owner 2026-12-23 报）。
        const hoverFit = () => seriesRow.evaluate((el) => {
          const box = el.getBoundingClientRect()
          // 量画出来的那块灰底，不读内部变量：盖住、淡出、位置高低都算
          const slab = getComputedStyle(el, '::before')
          const at = new DOMMatrixReadOnly(slab.transform)
          const under = [...el.querySelectorAll('.concierge-browse-chip')].find(item => item.matches(':hover'))
          const item = under?.getBoundingClientRect()
          const lit = [...el.querySelectorAll('[data-fluid-hover-active]')]
          return { name: under?.textContent, lit: lit.map(node => node.textContent), shown: slab.visibility === 'visible' ? Number(slab.opacity) : 0,
            off: item ? [box.x + at.e - el.scrollLeft - item.x, box.y + at.f - el.scrollTop - item.y, Number.parseFloat(slab.width) - item.width, Number.parseFloat(slab.height) - item.height] : null }
        })
        const fits = (fit) => fit.shown === 1 && fit.lit.length === 1 && fit.lit[0] === fit.name && fit.off.every(value => Math.abs(value) < 1)
        await page.goto(`${origin}/?view=browse&f.sourceType=mock_exam`, { waitUntil: 'networkidle' })
        await page.waitForTimeout(600)
        const closed = await chip('名校联考').boundingBox()
        const y = closed.y + closed.height / 2
        await page.mouse.move(closed.x + 30, y)
        await page.mouse.click(closed.x + 30, y)
        await page.waitForTimeout(300)
        let fit = await hoverFit()
        check(label('特色分类：点开一类后，悬停灰底贴着鼠标下的胶囊'), fits(fit), JSON.stringify(fit))
        await page.mouse.move(5, 700)
        const open = await chip('名校联考').boundingBox()
        await page.mouse.move(open.x + 30, y)
        await page.mouse.click(open.x + 30, y)
        await page.waitForTimeout(300)
        fit = await hoverFit()
        check(label('特色分类：收起一类后，悬停灰底贴着鼠标下的胶囊'), fits(fit), JSON.stringify(fit))
        await page.mouse.move(closed.x + 60, y, { steps: 6 })
        await page.waitForTimeout(300)
        fit = await hoverFit()
        check(label('特色分类：收起后移到「名校联考」，灰底没有错开'), fits(fit) && fit.name === '名校联考', JSON.stringify(fit))
        await page.mouse.move(5, 700)
        // 平板和半屏窗口放不下 11 个城市：那一排横滑，不折行。
        for (const width of [1024, 900, 820]) {
          await page.setViewportSize({ width, height: 900 })
          await page.goto(`${origin}/?view=browse&f.sourceType=mock_exam`, { waitUntil: 'networkidle' })
          await page.waitForTimeout(600)
          await step(`${width} 宽点开「大市精选」`, () => chip('大市精选').click(), async () => series() === 'city' && await rowCount() === leafCount('city'))
          // 右缘淡出 32px 提示还有；滚到头时最后一枚停在淡出之外。
          const edge = await seriesRow.evaluate((el) => {
            const gap = () => el.getBoundingClientRect().right - el.lastElementChild.getBoundingClientRect().right
            const start = gap()
            el.scrollLeft = el.scrollWidth
            return { start, end: gap(), mask: getComputedStyle(el).maskImage }
          })
          check(label(`特色分类 · ${width} 宽：右缘淡出，滚到头最后一枚不被盖住`), edge.start < 0 && edge.end >= 32 && edge.mask.includes('linear-gradient'), JSON.stringify(edge))
        }
        await page.setViewportSize({ width: 1440, height: 900 })
      }
      // 系列的下一层占着月份那一排：链接里带的月份列在列表上方，能去掉。
      await page.goto(`${origin}/?view=browse&f.sourceType=mock_exam&f.series=city&f.month=3`, { waitUntil: 'networkidle' })
      await page.waitForTimeout(600)
      const monthEntry = page.getByRole('button', { name: /^月份：.*移除这个筛选$/ })
      const monthListed = await monthEntry.count() === 1
      if (monthListed) await monthEntry.click()
      await page.waitForTimeout(300)
      check(label('特色分类：没有月份胶囊时，选着的月份看得见、去得掉'), monthListed && !page.url().includes('f.month') && series() === 'city', page.url())
      // 只带 f.series 的链接：第二排看得见；搜索以后这个条件列在结果上方，点一下就去掉。
      await page.goto(`${origin}/?view=browse&f.series=city.wenzhou`, { waitUntil: 'networkidle' })
      await page.waitForTimeout(600)
      check(label('特色分类：只带 f.series 的链接按「模拟」打开'), await chip('温州').getAttribute('aria-pressed') === 'true' && await rowCount() === 1, page.url())
      await page.locator('.concierge-desk form input').first().fill('the')
      await page.keyboard.press('Enter')
      const seriesEntry = page.getByRole('button', { name: '特色分类：大市精选 · 温州，移除这个筛选' })
      await seriesEntry.waitFor({ timeout: 8000 }).catch(() => {})
      const listed = await seriesEntry.count() === 1
      check(label('特色分类：搜索后条件列在结果上方'), listed, page.url())
      // 搜索的筛选面板里，月份能和系列一起选。
      await page.getByRole('button', { name: /^筛选/ }).first().click()
      await page.getByRole('button', { name: /^3月/ }).first().click()
      await page.waitForTimeout(300)
      check(label('特色分类：搜索后还能再选月份'), new URL(page.url()).searchParams.get('f.month') === '3' && series() === 'city.wenzhou', page.url())
      await page.getByRole('button', { name: /^筛选/ }).first().click()
      await seriesEntry.waitFor({ timeout: 8000 }).catch(() => {})
      if (listed) await seriesEntry.click()
      await page.waitForTimeout(300)
      check(label('特色分类：点一下去掉这个条件'), listed && series() === null && await seriesEntry.count() === 0, page.url())

      // 6. 浏览页展开卷行
      await fresh('/?view=browse')
      await arm(page, { row: '.concierge-paper-row' })
      await page.locator('.concierge-paper-row button.eqb-row-hit[aria-expanded]').first().click()
      run = await collect(page, 1200)
      check(label('浏览页展开卷行：被点的行上沿不动'), run.after.every(f => f.o.row && f.o.row.y === run.base.o.row.y), describe(run, 'row'))
      check(label('浏览页展开卷行：页面不自己滚'), run.after.every(f => f.sy === run.base.sy), `scrollY ${run.base.sy} → ${run.after.at(-1)?.sy}`)

      // 7. 连点只算最后一下
      await fresh('/')
      await page.locator('header.topbar').getByRole('link', { name: '个人空间' }).click()
      await page.waitForTimeout(60)
      await page.locator('header.topbar').getByRole('link', { name: '獭獭词典' }).click()
      await page.waitForTimeout(2500)
      await page.locator('main:not([data-page-shell-placeholder])').first().waitFor({ timeout: 30_000 }).catch(() => {})
      check(label('连点：停在最后点的獭獭词典'), new URL(page.url()).searchParams.get('view') === 'word'
        && await page.locator('main:not([data-page-shell-placeholder])').count() > 0, page.url())

      // 8. 后退回到原来的滚动位置（卷行展开后页面才够长；电脑上演示题库只有一套卷，换矮窗口才滚得动）
      await fresh('/?view=browse')
      if (mode === 'desk') await page.setViewportSize({ width: 1440, height: 520 })
      await page.locator('.concierge-paper-row button.eqb-row-hit[aria-expanded]').first().click()
      await page.waitForTimeout(300)
      const target = await page.evaluate(() => { const max = document.documentElement.scrollHeight - innerHeight; scrollTo(0, Math.min(200, max)); return Math.round(scrollY) })
      await page.waitForTimeout(200)
      await page.locator('.concierge-open-paper').first().click()
      await page.locator('.paper-browse-content').first().waitFor()
      await page.goBack()
      await page.waitForTimeout(1500)
      const restored = await page.evaluate(() => Math.round(scrollY))
      check(label('后退：回到原来的滚动位置'), target > 0 && Math.abs(restored - target) <= 2, `left at ${target}, back at ${restored}`)

      // 9. 新页的壳出来以后后退：马上回到首页，不再挂着「正在打开」（审查 Must Fix）
      await fresh('/')
      await page.locator('header.topbar').getByRole('link', { name: '个人空间' }).click()
      // 每帧看一次：壳只露面约 300ms，locator.waitFor 的轮询最慢隔 500ms，会错过。
      const shellShown = await page.waitForFunction(() => document.querySelector('main[data-page-shell-placeholder]') !== null, null, { polling: 'raf' }).then(() => true, () => false)
      await page.goBack()
      await page.waitForTimeout(150)
      check(label('壳出来后后退：壳马上撤掉，回到首页'), shellShown
        && await page.locator('main[data-page-shell-placeholder]').count() === 0
        && new URL(page.url()).searchParams.get('view') === null
        && await page.locator('.concierge-stage').count() > 0, `shell shown ${shellShown}, url ${page.url()}`)
      await page.waitForTimeout(1500)
      check(label('壳出来后后退：块到了也还停在首页'), new URL(page.url()).searchParams.get('view') === null
        && await page.locator('.concierge-stage').count() > 0, page.url())
      check(label('换页结束后薄纱和光标都撤掉'), await page.evaluate(() => !document.documentElement.hasAttribute('data-page-pending')
        && !document.documentElement.hasAttribute('data-page-veil')),
        await page.evaluate(() => `html 上的属性 ${document.documentElement.getAttributeNames().join(' ')}`))

      // 9b. 浏览 → 整卷（冷开）：壳的等待点消失以后直接是整卷灰块或纸，中间正文没有空帧（最多 1 帧）
      await fresh('/?view=browse')
      await page.locator('.concierge-paper-row button.eqb-row-hit[aria-expanded]').first().click()
      await page.waitForTimeout(400)
      await page.evaluate(() => {
        window.__paperFrames = []
        const tick = () => {
          const dots = !!document.querySelector('[data-page-shell-placeholder] .page-shell-wait')
          const content = !!document.querySelector('.paper-browse-content')
          const skeleton = !content && !!document.querySelector('.paper-browse-skeleton-sheet')
          window.__paperFrames.push(dots ? 'dots' : skeleton ? 'skeleton' : content ? 'paper' : 'other')
          window.__paperTimes = window.__paperTimes ?? []
          window.__paperTimes.push(performance.now())
          if (window.__paperFrames.length < 400) requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      })
      await page.locator('.concierge-open-paper').first().click()
      await page.locator('.paper-browse-content').first().waitFor()
      await page.waitForTimeout(200)
      const { paperFrames, paperTimes } = await page.evaluate(() => ({ paperFrames: window.__paperFrames, paperTimes: window.__paperTimes }))
      const firstDots = paperFrames.indexOf('dots')
      const lastDots = paperFrames.lastIndexOf('dots')
      const firstPaper = paperFrames.findIndex((f, i) => i > lastDots && (f === 'skeleton' || f === 'paper'))
      const gap = firstDots >= 0 && firstPaper > lastDots ? firstPaper - lastDots - 1 : -1
      check(label('浏览 → 整卷冷开：等待点之后直接是灰块或纸，没有空帧'), gap >= 0 && gap <= 1,
        `dots ${firstDots}–${lastDots}, paper from ${firstPaper}, empty frames ${gap}`)
      // 灰块出了就留满 --wait-min-visible（500ms）再换纸，不闪一两帧（审查意见；容 50ms 帧误差）。
      const firstSkeleton = paperFrames.indexOf('skeleton')
      const firstContent = paperFrames.indexOf('paper')
      const skeletonMs = firstSkeleton >= 0 && firstContent > firstSkeleton ? Math.round(paperTimes[firstContent] - paperTimes[firstSkeleton]) : null
      check(label('浏览 → 整卷冷开：灰块出了至少留 500ms'), skeletonMs !== null && skeletonMs >= 450,
        `skeleton ${skeletonMs ?? 'none'}ms`)


      // ---- 二期第一批 ----
      await multiplyPapers(ctx, 10)
      const rowHit = (i) => page.locator('[data-paper-row-key] button.eqb-row-hit').nth(i)
      const rowKey = (i) => page.locator('[data-paper-row-key]').nth(i).getAttribute('data-paper-row-key')
      // 按坐标点：Playwright 自己的 click 会先把目标滚进视口，那一下滚动不是产品行为。
      const clickRow = async (i) => {
        const box = await rowHit(i).boundingBox()
        await page.mouse.click(box.x + Math.min(160, box.width / 2), box.y + Math.min(box.height / 2, page.viewportSize().height - box.y - 4))
      }
      await fresh('/?view=browse')
      const [first, second, third] = [await rowKey(0), await rowKey(1), await rowKey(2)]

      // 10. 展开
      await armRows(page)
      await clickRow(1)
      let rows = await collectRows(page, 1300)
      const expandBase = rows.series(second)[0]
      check(label('展开卷行：被点的行每一帧不动'), rows.series(second).every(y => Math.abs(y - expandBase) < 0.5), rows.series(second).slice(0, 8).join(','))
      let steep = rows.steepest(third)
      check(label('展开卷行：下面一行连续走（最快一帧 ≤ 全程 15%）'), steep.total > 8 && steep.smooth, JSON.stringify(steep))
      check(label('展开卷行：内容不压到下一行'), rows.overlaps.length === 0, JSON.stringify(rows.overlaps[0]?.rows.slice(1, 3)))
      check(label('展开卷行：落定后不再动、页面不自己滚'), rows.settledAt !== null && rows.after.every(f => f.sy === rows.base.sy), `settled ${rows.settledAt}ms`)
      const expandSettled = rows.settledAt
      const foldHeight = steep.total

      // 11. 收起
      await page.waitForTimeout(300)
      await armRows(page)
      await clickRow(1)
      rows = await collectRows(page, 1300)
      steep = rows.steepest(third)
      check(label('收起卷行：被点的行每一帧不动'), rows.series(second).every(y => Math.abs(y - expandBase) < 0.5), rows.series(second).slice(0, 8).join(','))
      check(label('收起卷行：下面一行连续走（最快一帧 ≤ 全程 15%）'), steep.total > 8 && steep.smooth, JSON.stringify(steep))
      check(label('收起卷行：收着的内容不压到下一行'), rows.overlaps.length === 0, JSON.stringify(rows.overlaps[0]?.rows.slice(1, 3)))
      check(label('收起卷行：比展开先落定（快一档）'), rows.settledAt !== null && rows.settledAt < expandSettled, `collapse ${rows.settledAt}ms, expand ${expandSettled}ms`)
      // 行走位时量到的是半路的位置，走完要重量：展开、收起后鼠标不离开列表，移到下面一行，灰底要罩在那一行上（BUB-570）。
      if (mode === 'desk') {
        const slabFits = async (name) => {
          const next = await rowHit(2).boundingBox()
          await page.mouse.move(next.x + 160, next.y + next.height / 2, { steps: 4 })
          await page.waitForTimeout(300)
          const slab = await page.locator('.concierge-paper-list').filter({ has: page.locator('[data-paper-row-key]') }).first().evaluate((list) => {
            const style = getComputedStyle(list, '::before')
            const heads = [...list.querySelectorAll('.concierge-paper-row-head')]
            const head = heads.find(item => item.matches(':hover'))
            const box = head?.getBoundingClientRect()
            const height = Number.parseFloat(style.height)
            const top = list.getBoundingClientRect().y + new DOMMatrixReadOnly(style.transform).f
            return { row: heads.indexOf(head), lit: heads.findIndex(item => item.hasAttribute('data-fluid-hover-active')),
              shown: style.visibility === 'visible' ? Number(style.opacity) : 0,
              // 行的灰底上下各收 4px，两头收得一样多才算罩正。
              above: box ? top - box.y : null, below: box ? box.bottom - top - height : null }
          })
          check(label(name), slab.row === 2 && slab.lit === 2 && slab.shown === 1
            && Math.abs(slab.above - slab.below) < 2 && slab.above > -1 && slab.above < 8, JSON.stringify(slab))
        }
        await slabFits('收起卷行后移到下面一行：悬停灰底罩在那一行上')
        await clickRow(1)
        await page.waitForTimeout(1300)
        await slabFits('展开卷行后移到下面一行：悬停灰底罩在那一行上')
        await clickRow(1)
        await page.waitForTimeout(1300)
      }

      // 12. 展开到一半再点
      await page.waitForTimeout(300)
      await armRows(page)
      await clickRow(1)
      await page.waitForTimeout(180)
      // 收回路上折叠块里的内容一帧都不跑到被点那一行的行头上面（量外层被挪着的时候内容在哪）。
      await page.evaluate(() => {
        const row = document.querySelectorAll('[data-paper-row-key]')[1]
        const head = row.querySelector('button.eqb-row-hit')
        const fold = row.querySelector('.eqb-fold')
        window.__midContent = []
        const end = performance.now() + 1000
        const tick = () => {
          const first = fold?.firstElementChild
          if (first && head) window.__midContent.push(first.getBoundingClientRect().top - head.getBoundingClientRect().bottom)
          if (performance.now() < end) requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      })
      await clickRow(1)
      rows = await collectRows(page, 1300)
      const midContent = await page.evaluate(() => window.__midContent)
      check(label('展开到一半再点：收回路上内容不跑到行头上面'), midContent.length > 0 && Math.min(...midContent) >= -1,
        `min content−head ${Math.min(...midContent).toFixed(1)}px over ${midContent.length} frames`)
      const midSeries = rows.series(third)
      const midPace = rows.steepest(third, foldHeight)
      check(label('展开到一半再点：下一行没有一帧跳（≤ 折叠块高 15%）'), midPace.smooth && Math.abs(midSeries.at(-1) - midSeries[0]) < 1,
        `${JSON.stringify(midPace)}, ${midSeries[0]} → ${midSeries.at(-1)}`)
      check(label('展开到一半再点：不压到下一行'), rows.overlaps.length === 0, JSON.stringify(rows.overlaps[0]?.rows.slice(1, 3)))

      // 13. 开着第一行再点第二行（一收一开）：先把第二行滚到视口中间（手机上第一行展开后第二行在屏外），
      // 上面那行收起要同一帧补滚动，被点的行不动；补不够时连续走。
      await page.waitForTimeout(300)
      await clickRow(0)
      await page.waitForTimeout(1200)
      await page.locator('[data-paper-row-key]').nth(1).evaluate((row) => row.scrollIntoView({ block: 'center' }))
      await page.waitForTimeout(300)
      await armRows(page)
      await clickRow(1)
      rows = await collectRows(page, 1300)
      steep = rows.steepest(second)
      check(label('一收一开：被点的行不动或连续走'), steep.smooth, JSON.stringify(steep))
      check(label('一收一开：收起的内容不压到下面的行'), rows.overlaps.length === 0, JSON.stringify(rows.overlaps[0]?.rows.slice(0, 3)))

      // 14. 键盘开合不演
      await fresh('/?view=browse')
      await rowHit(1).focus()
      await armRows(page)
      await page.keyboard.press('Enter')
      rows = await collectRows(page, 600)
      const keyboardMoves = rows.series(third)
      check(label('键盘展开：不走位，一帧到'), keyboardMoves.length > 2 && new Set(keyboardMoves.slice(1)).size === 1, keyboardMoves.slice(0, 6).join(','))
      void first

      // 15. 讲评栏开合（只电脑：≥1440 停靠）
      if (mode === 'desk') {
        const tracks = { sheet: '.paper-browse-zoom', panel: '.paper-browse-lecture-panel', dock: '.paper-browse-group-dock' }
        const movedAt = (run) => run.after.findIndex(f => f.o.sheet && (!run.base.o.sheet || f.o.sheet.x !== run.base.o.sheet.x || f.o.sheet.op !== run.base.o.sheet.op))
        const panelFrom = (run) => run.after.findIndex(f => f.o.panel && f.o.panel.op > 0)
        // 每次都重开卷：讲评数据只在每张卷第一次打开讲评栏时取，合上再开量不到第一次的慢。
        ;({ run, runs, tries, seen } = await quickest(label('讲评栏打开'), async () => {
          await fresh('/')
          await page.setViewportSize({ width: 1470, height: 801 })
          await page.locator('[data-home-section="recent"] .eqb-row-hit').first().click()
          await page.locator('.paper-browse-content').waitFor()
          await page.waitForTimeout(1500)
          const cpu = await mainThreadCpu(page)
          await arm(page, tracks)
          const { result: run, spent } = await spend(cpu, async () => {
            await page.locator(CARD_LECTURE).click()
            return collect(page, 1200)
          })
          return { run, respond: run.after[movedAt(run)]?.t ?? null, cost: await cpu.cost(spent) }
        }))
        // 点「讲评」要重画、重排整卷，空闲时也要 80–100ms（BUB-588 提速后，2026-12-22 在 4 核容器上量），机器一忙照样会过 100ms。
        // 三次都过 100ms 时照样看帧数和 CPU 开销（respondsFast）。
        check(label('讲评栏打开：纸和讲评栏同一帧起步'), runs.every(run => startsTogether(run, movedAt(run), panelFrom(run))),
          runs.map(run => `sheet 第 ${movedAt(run)} 帧 ${run.after[movedAt(run)]?.t}ms, panel 第 ${panelFrom(run)} 帧 ${run.after[panelFrom(run)]?.t}ms`).join(' || '))
        check(label('讲评栏打开：100ms 内有回应'), respondsFast(seen, LECTURE_COST.desk), `sheet ${tries}`)
        const paces = runs.map(run => steepestStep([run.base, ...run.after].filter(f => f.o.sheet).map(f => ({ v: f.o.sheet.x, ft: f.ft }))))
        check(label('讲评栏打开：纸连续让位（最快一帧 ≤ 全程 15%）'), paces.every(pace => pace.whole > 8 && pace.smooth), JSON.stringify(paces))
        // 根上的变量一写，整页都要重算样式（约 20ms）；手机顶栏收放用的高度电脑上不写（BUB-588）。
        check(label('讲评栏打开：不写只有手机用的顶栏高度'), await page.evaluate(() => document.querySelector('.paper-browse-page > .topbar').style.getPropertyValue('--paper-chrome-h')) === '')
        const dockGone = (run) => run.after.find(f => !f.o.dock || f.o.dock.op === 0)?.t ?? null
        check(label('讲评栏打开：题组操作条淡出（不一帧消失）'), runs.every(run => dockGone(run) === null || run.after.some(f => f.o.dock && f.o.dock.op > 0 && f.o.dock.op < 1)), `gone at ${runs.map(dockGone).join('、')}ms`)
        await arm(page, tracks)
        await page.getByRole('button', { name: '关闭讲评', exact: true }).click()
        run = await collect(page, 1200)
        const panelLeft = run.after.filter(f => f.o.panel)
        check(label('讲评栏合上：讲评栏和纸一起回去、走完才卸'), panelLeft.length > 3 && run.after.at(-1).o.panel === null
          && (run.after.at(-1).o.sheet?.x ?? 0) !== (run.base.o.sheet?.x ?? 0), `panel frames ${panelLeft.length}`)

        // 卷子中段开、合讲评栏：正在读的那一段纵向一帧都不动、窗口不滚（R6）。顶栏在这页跟着卷面滚走，
        // 用户点「讲评」前得先滚回去；这里直接触发按钮（不让 Playwright 先把按钮滚进视口），量产品自己有没有滚。
        await page.mouse.move(700, 400)
        await page.mouse.wheel(0, 900)
        await page.waitForTimeout(800)
        for (const step of ['打开', '合上']) {
          const reading = await page.evaluate((ms) => new Promise(done => {
            const anchor = [...document.querySelectorAll('.paper-browse-content :is(p, li, td, h2, h3)')].find(e => e.getBoundingClientRect().top > 120)
            const tops = []
            const scrolls = []
            const t0 = performance.now()
            const tick = () => {
              tops.push(anchor.getBoundingClientRect().top)
              scrolls.push(scrollY)
              if (performance.now() - t0 < ms) requestAnimationFrame(tick)
              else done({ drift: Math.max(...tops) - Math.min(...tops), scrolled: Math.max(...scrolls) - Math.min(...scrolls), start: scrolls[0] })
            }
            requestAnimationFrame(tick);
            (document.querySelector('[aria-label="关闭讲评"]') ?? document.querySelector('.paper-browse-group-dock-slot:not([hidden]) .paper-browse-group-dock-lecture')).click()
          }), 1000)
          check(label(`卷子中段${step}讲评栏：正在读的那段纵向不动、不滚`), reading.start > 300 && reading.drift <= 1 && reading.scrolled === 0, JSON.stringify(reading))
          await page.waitForTimeout(400)
        }

        // 题先选好、解析后到（BUB-647：从小卡打开讲评，或刚开讲评就点题）：解析到了要补上依据，和解析到了再点这道题一样；
        // 等的时候不写「解析未发布」，獭獭的黑板也不写「还没做好」。
        const evidence = []
        const lectureFile = path.join(rootDir, 'test-fixtures/retired-paper-assets', new URL(page.url()).searchParams.get('paperId'), 'latest/analyses/reading-choice-analysis-v1.json')
        for (const early of [true, false]) {
          const other = await page.context().newPage()
          let release = () => {}
          const held = new Promise(resolve => { release = resolve })
          await other.route('**/analyses/reading-choice-analysis-v1.json*', async route => { if (early) await held; await route.fulfill({ path: lectureFile }) })
          await other.goto(page.url().replace(/[?&](lecture|questionId)=[^&]*/g, ''))
          const stem = other.locator('.paper-browse-content .ps-question-stem-button').first()
          await stem.waitFor()
          await other.locator(CARD_LECTURE).click()
          if (!early) await other.waitForTimeout(1500)
          await stem.click({ position: { x: 4, y: 4 } })
          await other.waitForTimeout(700)
          const waiting = await other.locator('.paper-browse-lecture-panel').innerText()
          if (early) check(label('选好题等解析时不写「解析未发布」「还没做好」'), !/解析未发布|还没做好/u.test(waiting), waiting.slice(0, 120))
          release()
          await other.waitForTimeout(1500)
          evidence.push(await other.evaluate(() => [...document.querySelectorAll('.paper-browse-content mark.ps-evidence-anchor--active')].map(mark => mark.textContent).join('|')))
          await other.close()
        }
        check(label('解析后到也标出依据，和晚点再点题一样'), evidence[0] !== '' && evidence[0] === evidence[1], JSON.stringify(evidence).slice(0, 200))

        // 讲评栏换题（BUB-522 跟进，Owner 2026-12-17「点题比较跳」）：点卷面上的另一道题，100ms 内讲评栏有回应（不再等 500ms 双击窗口）；
        // 讲解区走共享 ContentSwap：旧内容的替身淡出、新内容淡入，不一帧硬切；落定后替身卸掉。
        // 样卷没配讲评文件；没有讲评的组只有獭獭和「还没做好」，没有讲解可换（BUB-739）。这里给它一份再重开。
        await page.route('**/analyses/reading-choice-analysis-v1.json*', route => route.fulfill({ path: lectureFile }))
        await page.goto(page.url().replace(/[?&](lecture|questionId)=[^&]*/g, ''))
        await page.locator('.paper-browse-content .ps-question-stem-button').first().waitFor()
        await page.waitForTimeout(1500)
        await page.locator(CARD_LECTURE).click()
        await page.waitForTimeout(900)
        const stems = page.locator('.paper-browse-content .ps-question-stem-button')
        await stems.nth(0).evaluate(el => el.scrollIntoView({ block: 'center' }))
        await page.waitForTimeout(600)
        await stems.nth(0).click({ position: { x: 4, y: 4 } })
        await page.waitForTimeout(900)
        const swapCpu = await mainThreadCpu(page)
        const { run: swap, tries: swapTries, seen: swapSeen } = await quickest(label('讲评栏换题'), async (i) => {
        // 每次都换到一道没看过的题。
        const { result: run, spent } = await spend(swapCpu, () => stems.nth(i + 1).evaluate((stem, ms) => new Promise(done => {
          const frames = []
          let clickedAt = 0
          const t0 = performance.now()
          const tick = () => {
            const live = document.querySelector('.paper-browse-lecture-panel .eqb-content-swap__live')
            const ghost = document.querySelector('.paper-browse-lecture-panel .eqb-content-swap__ghost')
            frames.push({ t: Math.round(performance.now() - clickedAt), live: live ? Number(getComputedStyle(live).opacity) : null, ghost: ghost ? Number(getComputedStyle(ghost).opacity) : null })
            if (performance.now() - t0 < ms) requestAnimationFrame(tick)
            else done(frames)
          }
          requestAnimationFrame(() => {
            clickedAt = performance.now()
            const r = stem.getBoundingClientRect()
            const at = { bubbles: true, clientX: r.left + 4, clientY: r.top + 4, button: 0, pointerType: 'mouse' }
            stem.dispatchEvent(new PointerEvent('pointerdown', at))
            stem.dispatchEvent(new PointerEvent('pointerup', at))
            stem.dispatchEvent(new MouseEvent('click', { ...at, detail: 1 }))
            tick()
          })
        }), 900))
        const at = run.findIndex(f => f.ghost !== null)
        return { run, respond: run[at]?.t ?? null, frames: at + 1, cost: await swapCpu.cost(spent) }
        })
        check(label('讲评栏换题：100ms 内有回应（单击不等双击窗口）'), respondsFast(swapSeen), `ghost at ${swapTries}`)
        check(label('讲评栏换题：旧讲解淡出（不一帧消失）'), swap.some(f => f.ghost !== null && f.ghost > 0.05 && f.ghost < 0.95), JSON.stringify(swap.slice(0, 8)))
        check(label('讲评栏换题：新讲解淡入（不一帧硬切）'), swap.some(f => f.live !== null && f.live > 0.05 && f.live < 0.95), JSON.stringify(swap.slice(0, 8)))
        check(label('讲评栏换题：落定后替身卸掉、新讲解不透明'), swap.at(-1).ghost === null && swap.at(-1).live === 1, JSON.stringify(swap.at(-1)))
        // 上面正好量了两次时已停在第 3 题，先换开，下面第一下才真的换题。
        if (swapSeen.length === 2) { await stems.nth(1).click({ position: { x: 4, y: 4 } }); await page.waitForTimeout(900) }
        // 连点（演到一半又换）：只落最后一题，替身卸掉，新讲解不透明。
        const burst = await page.evaluate(() => new Promise(done => {
          const all = [...document.querySelectorAll('.paper-browse-content .ps-question-stem-button')]
          const tap = (stem) => {
            const r = stem.getBoundingClientRect()
            const at = { bubbles: true, clientX: r.left + 4, clientY: r.top + 4, button: 0, pointerType: 'mouse' }
            stem.dispatchEvent(new PointerEvent('pointerdown', at))
            stem.dispatchEvent(new PointerEvent('pointerup', at))
            stem.dispatchEvent(new MouseEvent('click', { ...at, detail: 1 }))
          }
          // 两下隔 60ms、点在离得远的两道题上：闸门不当双击，第二下照样换题。
          tap(all[2])
          setTimeout(() => tap(all[0]), 60)
          setTimeout(() => {
            const live = document.querySelector('.paper-browse-lecture-panel .eqb-content-swap__live')
            done({
              ghosts: document.querySelectorAll('.eqb-content-swap__ghost').length,
              live: live ? Number(getComputedStyle(live).opacity) : null,
              active: all[0].closest('.ps-question')?.classList.contains('ps-question--active') ?? null,
            })
          }, 1000)
        }))
        check(label('讲评栏连点换题：只落最后一题、替身卸掉、新讲解不透明'), burst.ghosts === 0 && burst.live === 1 && burst.active === true, JSON.stringify(burst))
      }
      check(label('没有页面错误'), errors.length === 0, errors.join(' | '))
      await ctx.close()
    }
    await checkDraftRail(browser)
    if (!ONLY_PHONE_SHEETS) await checkClassicScrollbars(origin)
    for (const engine of ['chromium', 'webkit']) await checkPhonePaperSheet(origin, engine)
    if (!ONLY_PHONE_SHEETS) await checkDraftZoom()
  } finally {
    await browser.close()
  }
}

try {
  await main()
} catch (error) {
  failed += 1
  console.error(`FAIL setup: ${error.stack ?? error}`)
}
console.log(`\n=== Results: ${passed} passed, ${failed} failed ===`)
process.exit(failed ? 1 : 0)
