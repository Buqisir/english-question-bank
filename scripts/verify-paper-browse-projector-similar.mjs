#!/usr/bin/env node
// 整卷页投屏的键盘操作、配相似的深链接（BUB-670 第 4 步）：在真浏览器里按键、点按钮，看选中的题、地址和发出的请求。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'
import { chromium } from '../app/node_modules/playwright/index.mjs'
import { createCanonicalConsumerRuntime } from '../server/paper-canonical/consumerRuntime.mjs'
import { fulfillPaperBrowseOpenScreen } from './lib/paperBrowseOpenScreenFixture.mjs'

const paperId = 'paper-2022-ii'
const store = new URL('../test-fixtures/paper-canonical/publications/ticket-32-remaining-v1/store/', import.meta.url)
const db = new DatabaseSync(new URL('publication.sqlite', store).pathname, { readOnly: true })
const consumption = createCanonicalConsumerRuntime({ rootDir: store.pathname, db }).load({ paperId, consumerId: 'screen', version: 'v1' })
db.close()
const capture = JSON.parse(readFileSync(new URL(`${paperId}/versions/v1/paper-asset.json`, store)))
const asset = JSON.parse(Buffer.from(capture.documents.find(row => row.roles.includes('asset-projection')).encodedBytes, 'base64'))
const group = name => `group-2022-ii-${name}`
const question = number => `q-2022-ii-0${number}`

const actor = { id: 'fixture-owner', username: 'Owner', role: 'owner', accountKind: 'human' }
const actorScope = { authMode: 'enforced', userId: actor.id, role: actor.role, accountKind: actor.accountKind }
const card = id => ({ id, title: id, groupType: 'reading', questionIds: [], canonicalPaperId: 'paper-other', draftPaperButtonState: 'add', canAddToDraftPaper: true })
const candidates = ['group-candidate-1', 'group-candidate-2']

// 阅读 A 三道题的最小讲评：正确项各有两处依据，用来看依据虚线。
const readingA = asset.content.groups[group('reading-a')]
const evidence = [['para-2022-ii-reading-a-6', 'We offer scholarships to low-income schools and youth organizations'],
  ['para-2022-ii-reading-a-9', 'We require one chaperone']]
  .map(([paragraphId, quote], index) => ({ role: index ? 'supporting' : 'primary', paragraphId, quote, anchor: quote }))
const readingAnalysis = {
  schemaVersion: 'reading-choice-analysis-v1', paperId, sourceAssetVersion: asset.paper.assetVersion,
  targetGroups: [group('reading-a')], meta: { reviewStatus: 'reviewed' },
  groups: { [group('reading-a')]: { overview: '介绍儿童博物馆的团体活动。', discourseStructure: { summary: '分项说明。', paragraphs: [] } } },
  questions: Object.fromEntries(readingA.questionIds.map(id => [id, {
    skill: { primary: 'detail' }, questionFocus: '细节理解', stemTranslationZh: '题干译文', locationParaphrases: [],
    optionAnalysis: asset.content.questions[id].options.map(option => option.label === { [question(21)]: 'C', [question(22)]: 'C', [question(23)]: 'D' }[id]
      ? { label: option.label, optionTranslationZh: '译文', status: 'correct', evidence }
      : { label: option.label, optionTranslationZh: '译文', status: 'wrong', trap: { primaryType: 'unsupportedClaim', claim: option.text, explanation: '原文没有提到。' } }),
  }])),
}

// 点词回包：这个义会写出第 62 空的答案（BUB-765）。
const leakEntry = { entryId: 'w:scream', version: 1, headword: 'scream', kind: 'word', lists: [], variants: [], forms: [], pronunciations: [],
  counts: { gaokao: 3, mock: 1 }, senses: [{ senseId: 'w:scream#s1', pos: 'n.', glossZh: '尖叫声', origin: 'gaokao', folded: false, counts: { gaokao: 3, mock: 1 }, examples: [] }] }

const server = await createServer({ root: new URL('../app', import.meta.url).pathname, server: { host: '127.0.0.1', port: 0 } })
await server.listen()
const origin = server.resolvedUrls.local[0]
const browser = await chromium.launch({ headless: true, channel: 'chromium' })

async function scenario(name, target, verify, { width = 1470, similarFailures = 0, analysis = null } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 801 }, reducedMotion: 'reduce' })
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  page.setDefaultNavigationTimeout(60_000) // 冷启动第一次开页要现编译，机器忙时不止几秒（BUB-764）
  const similar = [], errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/auth/me') return route.fulfill({ json: { authRequired: true, user: actor } })
    if (url.pathname === '/api/paper-browse/open') return fulfillPaperBrowseOpenScreen(route, { asset, consumption, actorScope })
    if (/^\/api\/similar-(questions|passages)$/.test(url.pathname)) {
      similar.push({ path: url.pathname, body: route.request().postDataJSON() })
      if (similar.length <= similarFailures) return route.fulfill({ status: 500, json: { error: 'fixture similar failure' } })
      return route.fulfill({ json: { seedProfile: { groupType: 'reading' }, groupCards: candidates.map(card),
        results: candidates.map(id => ({ groupId: id, title: id, sourceLabel: '测试卷', reasons: [], matchedQuestionIds: [] })),
        poolStats: { totalInPool: 2, returned: 2 } } })
    }
    if (url.pathname === '/api/paper-dictionary/status') return route.fulfill({ json: { schemaVersion: 'paper-dictionary-status-v1', enabled: true, available: true,
      phrasesAvailable: true, dictionaryVersion: 'v', reason: 'ready', sensePick: { enabled: false }, limits: { maxWordUtf16: 64, maxBodyBytes: 4096, maxResponseBytes: 65536 } } })
    if (url.pathname === '/api/paper-dictionary/lookup') return route.fulfill({ json: { schemaVersion: 'paper-dictionary-response-v1', requestId: 'r', sourceRevision: route.request().postDataJSON().sourceRevision,
      dictionaryVersion: 'v', selectedText: 'screams', status: 'found', entries: [], truncated: false, attribution: '', otter: leakEntry, otterSenseId: null, blankLeaks: [{ senseId: 'w:scream#s1', nos: ['62'] }] } })
    if (url.pathname === '/api/question-groups') return route.fulfill({ json: { questionGroups: [] } })
    if (url.pathname === '/api/draft-papers/current') return route.fulfill({ json: { draftSummary: null, draftPaper: null } })
    if (url.pathname.startsWith('/api/draft-papers')) return route.fulfill({ status: 400, json: { error: 'fixture definite reject' } })
    return route.fulfill({ status: 404, json: {} })
  })
  await page.route('**/paper-assets/**', route => analysis && route.request().url().includes('/analyses/reading-choice-analysis-v1.json')
    ? route.fulfill({ json: analysis }) : route.fulfill({ status: 404, body: '' }))
  try {
    await page.goto(`${origin}?${new URLSearchParams({ view: 'paper-browse', paperId, version: 'v1', ...target })}`)
    await page.locator('.paper-browse-group-card[data-paper-browse-anchor]').first().waitFor()
    await verify(page, similar)
    assert.deepEqual(errors, [])
    console.log('PASS', name)
  } finally {
    await context.close()
  }
}

const param = (page, key) => new URL(page.url()).searchParams.get(key)
/** 地址里的题号是选中的题；换题后等它变过来。 */
const selected = (page, id) => page.waitForFunction(expected => new URL(location.href).searchParams.get('questionId') === expected, id)
const cover = page => page.getByRole('button', { name: '显示答案', exact: true })
const hide = page => page.getByRole('button', { name: '收起答案', exact: true })
const onScreen = (page, id) => page.waitForFunction(expected => {
  const box = document.querySelector(`[data-paper-question-id="${expected}"]`)?.getBoundingClientRect()
  return box && box.top >= 0 && box.bottom <= innerHeight
}, id)
/** 不该有反应的键：等两帧，选中的题和答案都没动。刚换完题时旧内容的替身还在，所以只看有没有，不数个数。 */
async function ignored(page, act) {
  const state = () => page.evaluate(() => [new URL(location.href).searchParams.get('questionId'),
    ...['cover', 'hide'].map(name => document.querySelector(`.paper-browse-projector-${name}`) !== null)])
  const before = await state()
  await act()
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  assert.deepEqual(await state(), before)
}
const at = (name, number, more = {}) => ({ focusGroupId: group(name), questionId: question(number), lecture: '1', ...more })

try {
  await scenario('投屏：左右键换题、跨题组，题目滚进屏里', at('reading-a', 21, { projector: '1' }), async page => {
    await cover(page).waitFor()
    await page.keyboard.press('ArrowRight')
    await selected(page, question(22))
    await onScreen(page, question(22))
    await page.keyboard.press('ArrowRight')
    await selected(page, question(23))
    await page.keyboard.press('ArrowRight')
    await selected(page, question(24))
    assert.equal(param(page, 'focusGroupId'), group('reading-b'))
    await onScreen(page, question(24))
    await page.keyboard.press('ArrowLeft')
    await selected(page, question(23))
    assert.equal(param(page, 'focusGroupId'), group('reading-a'))
  })

  await scenario('投屏：小卡那句点了停在那一空、卷面不动，停下以后不再是键，换题照常滚', { lecture: '1', projector: '1' }, async page => {
    const place = () => page.evaluate(() => {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      for (let node; (node = walker.nextNode());) {
        const at = node.data.indexOf('screams')
        if (at < 0 || !node.parentElement.closest('.ps-surface')) continue
        const range = document.createRange()
        range.setStart(node, at)
        range.setEnd(node, at + 7)
        const box = range.getBoundingClientRect()
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
      }
      return null
    })
    await page.getByText('the screams').first().evaluate(node => node.scrollIntoView({ block: 'center' }))
    await page.waitForTimeout(300)
    const word = await place()
    await page.mouse.dblclick(word.x, word.y)
    const note = page.locator('[data-leak-note]')
    await note.waitFor()
    assert.equal(await note.innerText(), '显示答案后可看这里的意思')
    const before = await place()
    await note.getByRole('button').click()
    await selected(page, question(62))
    await cover(page).waitFor()
    await page.waitForTimeout(300)
    assert.ok(Math.abs((await place()).y - before.y) < 2, '点到的词留在原处')
    assert.equal(await note.innerText(), '显示答案后可看这里的意思')
    assert.equal(await note.getByRole('button').count(), 0, '已经停在那一空，只写字')
    // 空格显示答案，卡还开着，意思当场出来。
    await page.keyboard.press('Space')
    await hide(page).waitFor()
    await page.locator('.otter-entry--quick').getByText('尖叫声').waitFor()
    // 回到黑板再选题：照常滚到那道题。
    await page.locator('.otter-entry--quick').getByRole('button', { name: /关闭/ }).click()
    await page.getByRole('button', { name: '回到黑板' }).click()
    await page.locator('[data-paper-browse-anchor]').first().evaluate(node => node.scrollIntoView({ block: 'start' }))
    await page.waitForTimeout(300)
    await page.locator('.paper-browse-lecture-panel').getByRole('button', { name: /\d/ }).last().click()
    await page.waitForFunction(() => new URL(location.href).searchParams.get('questionId'))
    await onScreen(page, param(page, 'questionId'))
  })

  await scenario('投屏：第一题再往左、最后一题再往右都不动', at('reading-a', 21, { projector: '1' }), async page => {
    await cover(page).waitFor()
    await ignored(page, () => page.keyboard.press('ArrowLeft'))
    assert.equal(param(page, 'questionId'), question(21))
    for (let number = 22; number <= 65; number += 1) {
      await page.keyboard.press('ArrowRight')
      await selected(page, question(number))
    }
    await ignored(page, () => page.keyboard.press('ArrowRight'))
    assert.equal(param(page, 'questionId'), question(65))
  })

  await scenario('投屏：空格、回车显示和收起答案，换题后仍记着', at('reading-a', 21, { projector: '1' }), async page => {
    await cover(page).waitFor()
    await page.keyboard.press('Space')
    await hide(page).waitFor()
    await page.keyboard.press('Enter')
    await cover(page).waitFor()
    await page.keyboard.press('Space')
    await hide(page).waitFor()
    await page.keyboard.press('ArrowRight')
    await selected(page, question(22))
    await cover(page).waitFor()
    await page.keyboard.press('ArrowLeft')
    await selected(page, question(21))
    await hide(page).waitFor()
  })

  await scenario('投屏：翻页笔先显答案再到下一题，往回先收答案再到上一题', at('reading-a', 21, { projector: '1' }), async page => {
    await cover(page).waitFor()
    await page.keyboard.press('PageDown')
    await hide(page).waitFor()
    assert.equal(param(page, 'questionId'), question(21))
    await page.keyboard.press('PageDown')
    await selected(page, question(22))
    await cover(page).waitFor()
    await page.keyboard.press('PageUp')
    await selected(page, question(21))
    await hide(page).waitFor()
    await page.keyboard.press('PageUp')
    await cover(page).waitFor()
    assert.equal(param(page, 'questionId'), question(21))
  })

  await scenario('投屏：带 Ctrl、Alt、Shift 的键和输入框里的键不抢；焦点在按钮上时空格归按钮', at('reading-a', 21, { projector: '1' }), async page => {
    await cover(page).waitFor()
    await ignored(page, () => page.keyboard.press('Control+ArrowRight'))
    await ignored(page, () => page.keyboard.press('Alt+PageDown'))
    await ignored(page, () => page.keyboard.press('Shift+Space'))
    await page.evaluate(() => { const input = document.createElement('input'); input.id = 'fixture-input'; document.body.append(input); input.focus() })
    await ignored(page, () => page.keyboard.press('ArrowRight'))
    await page.evaluate(() => document.querySelector('#fixture-input').remove())
    // 在按钮上按空格只算点一次：点开投屏的那一下不会紧接着把答案也显出来。
    await cover(page).focus()
    await page.keyboard.press('Space')
    await hide(page).waitFor()
  })

  await scenario('投屏：开关写进地址，Esc 先退投屏再关讲评，退出后方向键不换题', at('reading-b', 25), async page => {
    const toggle = page.getByRole('button', { name: '投屏', exact: true })
    await toggle.click()
    await page.waitForFunction(() => new URL(location.href).searchParams.get('projector') === '1')
    await onScreen(page, question(25))
    assert.equal(await toggle.evaluate(node => node === document.activeElement), false)
    await cover(page).waitFor()
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !new URL(location.href).searchParams.has('projector'))
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false')
    await onScreen(page, question(25))
    await ignored(page, () => page.keyboard.press('ArrowRight'))
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !new URL(location.href).searchParams.has('lecture'))
  })

  await scenario('投屏：停在黑板没选题，进出投屏都留在正在看的那一组', at('reading-d', 32), async page => {
    await page.getByRole('button', { name: '回到黑板', exact: true }).click()
    await page.waitForFunction(() => !new URL(location.href).searchParams.has('questionId'))
    const atGroup = () => page.waitForFunction(id => Math.abs(document.querySelector(`.paper-browse-group-card[data-paper-browse-anchor="${id}"]`).getBoundingClientRect().top) < 120, group('reading-d'), { timeout: 5_000 })
    const toggle = page.getByRole('button', { name: '投屏', exact: true })
    for (const on of ['true', 'false']) {
      await toggle.click()
      await page.waitForFunction(on => document.querySelector('.paper-browse-projector-toggle')?.getAttribute('aria-pressed') === on, on)
      await atGroup()
    }
  })

  await scenario('投屏：比 1024 窄的屏不出开关，地址带了也不生效', at('reading-a', 21, { projector: '1' }), async page => {
    await selected(page, question(21))
    await page.locator('.similar-btn').first().waitFor()
    assert.equal(await page.getByRole('button', { name: '投屏', exact: true }).count(), 0)
    assert.equal(await cover(page).count(), 0)
    await ignored(page, () => page.keyboard.press('ArrowRight'))
  }, { width: 1000 })

  await scenario('配相似深链接：阅读按小题取一次，点返回解析、换题再换回来都不自己再开', at('reading-a', 22, { similar: '1' }), async (page, similar) => {
    await page.locator('.similar-rcard').first().waitFor()
    assert.equal(await page.locator('.similar-rcard').count(), 2)
    assert.deepEqual(similar.map(({ path, body }) => [path, body]), [['/api/similar-questions', { seeds: [{ questionId: question(22) }] }]])
    assert.equal(param(page, 'similar'), '1')
    await page.locator('.similar-backlink').click()
    await page.waitForFunction(() => !new URL(location.href).searchParams.has('similar'))
    assert.equal(await page.locator('.similar-rcard').count(), 0)
    await page.locator('.similar-btn').first().waitFor()
    for (const number of [21, 22]) {
      await page.locator(`.paper-browse-content [data-paper-question-id="${question(number)}"]`).click({ position: { x: 60, y: 12 } })
      await selected(page, question(number))
    }
    await page.waitForTimeout(300)
    assert.equal(similar.length, 1)
    assert.equal(await page.locator('.similar-rail').count(), 0)
  })

  await scenario('依据虚线：看配相似时不画，返回解析后回到原来那条', at('reading-a', 22), async page => {
    const line = page.locator('.pi-line-overlay:not([data-empty="true"]) .pi-line-path')
    const row = index => page.locator('.paper-browse-lecture-panel [data-pi-option-label="C"] [data-pi-evidence-kind="support"]').nth(index)
    const marked = () => page.locator('[data-paper-browse-evidence-line-anchor]').first().innerText()
    await line.waitFor({ state: 'attached' })
    await row(1).click()
    await page.waitForFunction(text => document.querySelector('[data-paper-browse-evidence-line-anchor]')?.textContent.includes(text), evidence[1].quote)
    await line.waitFor({ state: 'attached' })
    await page.locator('.similar-btn').first().click()
    await page.locator('.similar-rcard').first().waitFor()
    await page.waitForTimeout(500)
    assert.equal(await page.locator('.pi-line-overlay, .pi-line-offscreen-hint').count(), 0)
    assert.match(await marked(), /one chaperone/)
    await page.locator('.similar-backlink').click()
    await line.waitFor({ state: 'attached' })
    assert.match(await marked(), /one chaperone/)
    assert.equal(await row(1).getAttribute('aria-pressed'), 'true')
  }, { analysis: readingAnalysis })

  for (const [name, number] of [['cloze', 42], ['seven-choices', 37]]) {
    await scenario(`配相似深链接：${name} 按整篇取`, at(name, number, { similar: '1' }), async (page, similar) => {
      await page.locator('.similar-rcard').first().waitFor()
      assert.deepEqual(similar.map(({ path, body }) => [path, body]), [['/api/similar-passages', { groupId: group(name) }]])
    })
  }

  await scenario('配相似深链接：查无此题时不取，讲评照开', { lecture: '1', questionId: 'q-missing', similar: '1' }, async (page, similar) => {
    await page.waitForFunction(() => !new URL(location.href).searchParams.has('similar'))
    assert.equal(param(page, 'lecture'), '1')
    assert.equal(await page.locator('.similar-rail').count(), 0)
    assert.equal(similar.length, 0)
  })

  await scenario('配相似：没取到给重试；没加入草稿卷的还勾着', at('reading-a', 21, { similar: '1' }), async (page, similar) => {
    await page.locator('.similar-rail-error').waitFor()
    await page.locator('.similar-rail-error').getByRole('button', { name: '重试' }).click()
    await page.locator('.similar-rcard').first().waitFor()
    assert.deepEqual(similar.map(row => row.body), Array(2).fill({ seeds: [{ questionId: question(21) }] }))
    const box = page.locator('.similar-rcard input[type=checkbox]').first()
    await box.check()
    await page.getByText('已选 1 篇', { exact: true }).waitFor()
    await page.locator('.similar-rail-foot').getByRole('button', { name: '加入草稿卷' }).click()
    await page.getByText('1 篇没加入草稿卷，还勾着').waitFor()
    assert.equal(await box.isChecked(), true)
  }, { similarFailures: 1 })
} finally {
  await browser.close()
  await server.close()
}
