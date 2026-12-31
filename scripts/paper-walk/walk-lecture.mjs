// Online walk-through, lecture rail part (BUB-627): on an already open paper page, open 讲评, click
// every question and every blank the published lecture files cover, and record what the reader sees.
// Read-only: it only clicks. The verdicts are in shared/paper-qa/lecturePanel.mjs.
import path from 'node:path'
import { absentQuoteClicks, expectedSidecars, judgeLecture, judgeLectureConsole, lectureItems, lectureWithoutText, railShows } from '../../shared/paper-qa/lecturePanel.mjs'

const SETTLE_MS = 2500
// Two clicks closer than the page's 500 ms double-click window select a word instead of a question.
const CLICK_GAP_MS = 650

// In the page: what the rail and the paper show right now.
function readRail({ family }) {
  const panels = [...document.querySelectorAll('.paper-browse-lecture-panel')]
  const panel = panels.sort((a, b) => b.textContent.length - a.textContent.length)[0]
  const text = panel?.innerText || panel?.textContent || ''
  const paper = document.querySelector('.paper-browse-content') || document.body
  const outside = (selector) => [...paper.querySelectorAll(selector)].filter((e) => !panel?.contains(e))
  const marks = outside('mark.ps-evidence-anchor--active').map((e) => e.textContent)
  const seven = outside('.paper-browse-seven-clue-mark').length
  const anchors = outside('[data-paper-browse-evidence-line-anchor]').length
  return { questionId: panel?.querySelector('[data-pi-question-id]')?.dataset.piQuestionId ?? null,
    // The page's own mark for 「有解析但显示不出来」 (BUB-629); a page from before it says 「解析未发布」.
    unrenderable: Boolean(panel?.matches('[data-lecture-state="unrenderable"]') || panel?.querySelector('[data-lecture-state="unrenderable"]')),
    // 整组没有讲评时獭獭举着「还没做好」（BUB-739）；单道题缺的仍写「解析未发布」。
    unpublished: /解析未发布/u.test(text) || Boolean(panel?.querySelector('[data-lecture-state="unpublished"]')), length: text.trim().length, text: text.replace(/\s+/gu, ' ').slice(0, 4000),
    marks, marked: family === 'seven-choices' ? seven + marks.length > 0 : marks.length + anchors > 0 }
}

/**
 * @param {{ page: import('playwright-core').Page, open: object, analyses: Record<string, object>, mobile: boolean, outDir: string, consoleErrors?: string[],
 *   settled: (stems: string[]) => Promise<void> }} input settled: resolves once every named lecture file was answered (found or not)
 * @returns {Promise<{ findings: object[], clicks: number, shots: object[], without: string|null, empty: boolean, seconds: number }>}
 */
export async function walkLecture({ page, open, analyses, mobile, outDir, settled, consoleErrors = [] }) {
  const started = Date.now()
  const groups = open?.asset?.content?.groups || {}
  // 讲评从跟随卡片开；看未发布的版本没有卡片，键还在顶栏。手机上往下读顶栏会收走，先滚回卷首（BUB-739）。
  const toggle = page.locator('.paper-browse-lecture-toggle, .paper-browse-group-dock-slot:not([hidden]) .paper-browse-group-dock-lecture').first()
  await toggle.evaluate(() => { for (const element of document.querySelectorAll('*')) if (element.scrollTop > 0) element.scrollTop = 0; window.scrollTo(0, 0) })
  await page.waitForTimeout(600)
  await toggle.click({ timeout: 10_000 })
  await page.locator('.paper-browse-lecture-panel').first().waitFor({ state: 'attached', timeout: 10_000 })
  await settled(expectedSidecars(groups))
  await page.waitForTimeout(800)
  const { items, without, gaps } = lectureItems({ analyses, groups, questions: open?.asset?.content?.questions || {} })
  const withoutText = lectureWithoutText(without, groups)
  if (!items.length) return { findings: [], clicks: 0, shots: [], without: withoutText, empty: true, seconds: 0 }

  const attr = (name, value) => `[${name}="${String(value).replace(/["\\]/gu, '\\$&')}"]`
  const targetsOf = (item) => {
    if (item.family === 'writing') return [['答题框', `${attr('data-paper-browse-anchor', item.groupId)} .pi-writing-answer-box--lecture-trigger, ${attr('data-paper-browse-anchor', item.groupId)}.pi-writing-answer-box--lecture-trigger`]]
    const row = `li.ps-question${attr('data-paper-question-id', item.questionId)}`
    const blank = `button${attr('data-paper-blank-id', item.blankId)}`
    if (item.family === 'seven-choices' || item.family === 'grammar-fill') return [['空格', blank]]
    if (item.family === 'cloze') return [['空格', blank], ['题号', row]]
    return [['题号', `${row} .ps-question-stem-button, ${row}`]]
  }
  const rounds = items.map((item) => ({ item, targets: targetsOf(item) }))
  const clicks = [...gaps.map((item) => ({ item, via: '解析文件', seen: { gap: true } })),
    ...absentQuoteClicks(items)]
  const opened = clicks.length
  const shots = []
  const shotFamilies = new Set()
  let pressedAt = 0
  // All blanks first, then all rows: a click on the question already open proves nothing.
  for (let pass = 0; pass < 2; pass += 1) {
    for (const { item, targets } of rounds) {
      if (!targets[pass]) continue
      const [via, selector] = targets[pass]
      const target = page.locator(selector).first()
      if (!await page.locator(selector).count()) { clicks.push({ item, via, seen: { target: 'missing' } }); continue }
      await target.evaluate((element) => element.scrollIntoView({ block: 'center', behavior: 'instant' }))
      const press = (options) => mobile ? target.tap(options) : target.click({ position: { x: 6, y: 6 }, ...options })
      await page.waitForTimeout(Math.max(0, CLICK_GAP_MS - (Date.now() - pressedAt)))
      const before = await page.evaluate(readRail, item)
      pressedAt = Date.now()
      await press({ timeout: 4000 }).catch(() => press({ timeout: 4000, force: true })).catch(() => {})
      const shown = (now) => railShows(item, now, before)
      let now
      const until = Date.now() + SETTLE_MS
      for (;;) {
        await page.waitForTimeout(80)
        now = await page.evaluate(readRail, item)
        if (shown(now) && (!item.needsMark || now.marked)) break
        // 「解析未发布」 can flash while the previous question swaps out; give it a moment to change.
        if ((now.unpublished || now.unrenderable) && Date.now() > until - SETTLE_MS + 700) break
        if (Date.now() > until) break
      }
      clicks.push({ item, via, seen: { panel: shown(now) ? 'shown' : now.unrenderable ? 'unrenderable' : now.unpublished ? 'unpublished' : 'silent', marked: now.marked, marks: now.marks } })
      const last = clicks.at(-1)
      const troubled = judgeLecture([last]).length > 0
      const shotKey = troubled ? `${item.family}-bad` : item.family
      if (!shotFamilies.has(shotKey)) {
        shotFamilies.add(shotKey)
        await page.waitForTimeout(400)
        const file = `look-${mobile ? 'm' : 'd'}-lecture-${shotKey}.png`
        await page.screenshot({ path: path.join(outDir, file) })
        shots.push({ file, kind: 'lecture', what: `讲评栏：${mobile ? '手机' : '电脑'}，${item.no ? `第 ${item.no} 题` : '写作'}${troubled ? '（脚本已报出问题）' : ''}` })
      }
    }
  }
  return { findings: [...judgeLecture(clicks), ...judgeLectureConsole(consoleErrors)], clicks: clicks.length - opened, shots, without: withoutText, empty: false, seconds: Math.round((Date.now() - started) / 1000) }
}
