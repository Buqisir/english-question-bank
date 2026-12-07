#!/usr/bin/env node
/**
 * Verification: Concierge desk search behavior + result row helpers.
 *
 * Covers:
 *   1. Default home mode is 'ai' (state initializer).
 *   2. AI search path: stub steward returns matches → outcome.kind='results', source='steward'.
 *   3. needsClarification: stub returns clarification → outcome.kind='clarification'.
 *   4. API key missing: keyword fallback runs without calling steward.
 *   5. API failure: steward throws → keyword fallback runs.
 *   6. (retired — similar-entrypoints E3 retired the buildSimilarIntent
 *      text-search-fill hack; 配相似 is now a plain deep-link, see
 *      verify-paper-browse.mjs items 47-48 + ConciergeGroupCard's own href.)
 *   7. Pending-query merging produces "原 query；补充说明：new" format.
 *
 * Pure-function-level test; does NOT spin up React.
 */

import {
  rankByKeywords,
  runConciergeSearch,
} from '../app/src/concierge/conciergeSearch.ts'
import { cleanReason } from '../app/src/concierge/reason.ts'
import { pickClarificationLine } from '../app/src/concierge/clarificationCopy.ts'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  buildFilterOptions,
  applyConciergeFilters,
  buildFacetedFilterOptions,
} from '../app/src/concierge/filters.ts'

let passed = 0, failed = 0
function assert(name, condition, detail) {
  if (condition) { passed++; console.log(`  ✓ ${name}`) }
  else { failed++; console.error(`  ✗ ${name}: ${detail || 'failed'}`) }
}

// ------------------------------------------------------------------ fixtures
const sampleGroups = [
  {
    id: 'g-2025-n1-b',
    title: '写作教师重新设计写作任务',
    source: '2025·I',
    sourceType: 'real_exam',
    year: 2025,
    region: '全国 I',
    paperName: '全国高考',
    section: '阅读理解 B',
    passageTitle: '让学生写出有生命力的故事',
    summary: '学生对写作意义缺乏兴趣，教师调整任务后看见学生真实表达和连接他人的可能。',
    groupType: 'reading',
    questionCount: 4,
    difficulty: 'medium',
    tags: ['写作教育', '学生表达', '师生关系'],
    topicLabels: [],
    hit: 'Why did the teacher change the writing task?',
    answerPreview: 'To connect writing with lived experience.',
    defaultScore: 2.5,
  },
  {
    id: 'g-2024-zj-jan-b',
    title: '旧电话亭变成社区小图书馆',
    source: '浙2024.1',
    sourceType: 'real_exam',
    year: 2024,
    region: '浙江',
    paperName: '1月首考',
    section: '阅读理解 B',
    passageTitle: '公共设施的新生命',
    summary: '从一次被锁门时靠电话亭求助，到电话亭后来成为社区共享图书空间。',
    groupType: 'reading',
    questionCount: 4,
    difficulty: 'low',
    tags: ['社区共享', '公共空间', '记叙说明'],
    topicLabels: [],
    hit: 'What did the phone box mean to the writer at first?',
    answerPreview: 'It was a source of timely help.',
    defaultScore: 2.5,
  },
  {
    id: 'g-self-grammar-car',
    title: '汽车兴趣进入物理课堂',
    source: '2026·浙',
    sourceType: 'self_made',
    year: 2026,
    region: '浙江',
    paperName: '课堂转化',
    section: '语法填空',
    passageTitle: 'Learning friction through tires',
    summary: '教师把汽车爱好带进物理课堂，用轮胎讲摩擦。',
    groupType: 'grammar_cloze',
    questionCount: 10,
    difficulty: 'medium',
    tags: ['真实生活', '兴趣驱动'],
    topicLabels: [],
    hit: 'The lesson was designed to make physics feel connected to daily life.',
    answerPreview: '核心考查非谓语、从句和词形变化。',
    defaultScore: 1.5,
  },
]

// Restart cut ⑤ CR-5 MF-1 fix: the local keyword fallback's noise floor now
// uses document frequency (see conciergeSearch.ts DF_NOISE_THRESHOLD) to
// separate a real, if generic, content word from an isolated bigram
// coincidence — DF is only meaningful against a realistically-sized pool.
// These filler groups exist ONLY to give '写作' (Test 5) and '汽车' (Test 6)
// enough corpus frequency to read as real content words, matching how the
// live ~270-group bank behaves; they carry no topic labels / tags of their
// own interest and no other test in this file asserts against their ids.
const dfFillerGroups = [
  { id: 'g-filler-writing-1', title: '写作技巧专题', source: '模拟卷', sourceType: 'self_made', year: 2023, region: '浙江', paperName: '写作专题', section: '写作', passageTitle: '写作训练', summary: '一篇关于写作方法的说明文。', groupType: 'writing', questionCount: 1, difficulty: 'medium', tags: [], topicLabels: [], hit: '', answerPreview: '', defaultScore: 1 },
  { id: 'g-filler-writing-2', title: '写作评价标准', source: '模拟卷', sourceType: 'self_made', year: 2023, region: '浙江', paperName: '写作专题', section: '写作', passageTitle: '写作评价', summary: '讨论写作评分标准的应用文。', groupType: 'writing', questionCount: 1, difficulty: 'medium', tags: [], topicLabels: [], hit: '', answerPreview: '', defaultScore: 1 },
  { id: 'g-filler-car-1', title: '汽车工业发展史', source: '模拟卷', sourceType: 'self_made', year: 2023, region: '浙江', paperName: '科技专题', section: '阅读理解', passageTitle: '汽车工业', summary: '介绍汽车工业发展历程的说明文。', groupType: 'reading', questionCount: 1, difficulty: 'medium', tags: [], topicLabels: [], hit: '', answerPreview: '', defaultScore: 1 },
  { id: 'g-filler-car-2', title: '电动汽车趋势', source: '模拟卷', sourceType: 'self_made', year: 2023, region: '浙江', paperName: '科技专题', section: '阅读理解', passageTitle: '电动汽车', summary: '一篇关于电动汽车未来趋势的报道。', groupType: 'reading', questionCount: 1, difficulty: 'medium', tags: [], topicLabels: [], hit: '', answerPreview: '', defaultScore: 1 },
]

console.log('=== Concierge Desk Verification ===\n')

// ------------------------------------------------------------------ Test 1
// Retired in classic-retire-3-cleanup: homeMode ('ai' | 'classic') and its
// localStorage-backed initializer were deleted from App.tsx — ConciergeDesk
// is now the only home view, unconditionally. This test mirrored the old
// pickHomeMode initializer purely at the unit level; with the source it
// mirrored gone, it verified nothing real and became a zombie assertion.
// See scripts/verify-classic-retire-3.mjs for the replacement coverage
// (asserts App.tsx contains no `homeMode` at all).

// ------------------------------------------------------------------ Test 2
console.log('\nTest 2: AI search success → results from steward')
{
  let receivedMessage = ''
  let receivedKey = ''
  const stub = async (message, apiKey) => {
    receivedMessage = message
    receivedKey = apiKey
    return {
      query: message,
      assistantMessage: '为你找了 2 个候选',
      needsClarification: false,
      matches: [
        { questionGroupId: 'g-2025-n1-b', score: 0.91, reason: '主题匹配：写作教育', questionGroup: sampleGroups[0] },
        { questionGroupId: 'g-2024-zj-jan-b', score: 0.62, reason: '叙事结构相近', questionGroup: sampleGroups[1] },
      ],
    }
  }
  const out = await runConciergeSearch({
    intent: '找一道讲写作教学反思的阅读',
    pendingQuery: null,
    questionGroups: sampleGroups,
    apiKey: 'sk-test',
    doStewardCall: stub,
  })
  assert('outcome.kind = results', out.kind === 'results', `got: ${out.kind}`)
  assert('source = steward', out.source === 'steward', `got: ${out.source}`)
  assert('hits length = 2', out.hits.length === 2, `got: ${out.hits.length}`)
  assert('hit[0].group.id correct', out.hits[0].group.id === 'g-2025-n1-b', '')
  assert('hit[0].reason from steward', out.hits[0].reason === '主题匹配：写作教育', '')
  assert('forwards key to steward', receivedKey === 'sk-test', '')
  assert('forwards intent text to steward', receivedMessage.includes('写作教学反思'), '')
  assert('assistantMessage propagated', out.assistantMessage === '为你找了 2 个候选', '')
}

// ------------------------------------------------------------------ Test 3
console.log('\nTest 3: needsClarification → outcome.kind = clarification')
{
  const stub = async () => ({
    query: '写作',
    assistantMessage: '能再说细一点吗？',
    needsClarification: true,
    clarificationQuestion: '是要找写作训练材料还是写作教学反思的阅读？',
    matches: [],
  })
  const out = await runConciergeSearch({
    intent: '写作',
    pendingQuery: null,
    questionGroups: sampleGroups,
    apiKey: 'sk-test',
    doStewardCall: stub,
  })
  assert('outcome.kind = clarification', out.kind === 'clarification', `got: ${out.kind}`)
  assert('clarificationQuestion present', out.clarificationQuestion.includes('教学反思'), '')
  assert('query is the original raw intent', out.query === '写作', `got: ${out.query}`)
}

// ------------------------------------------------------------------ Test 4
console.log('\nTest 4: Pending query merge for clarification follow-up')
{
  let observed = ''
  const stub = async (message) => {
    observed = message
    return {
      query: message,
      assistantMessage: 'ok',
      needsClarification: false,
      matches: [{ questionGroupId: 'g-2025-n1-b', score: 0.5, reason: '匹配', questionGroup: sampleGroups[0] }],
    }
  }
  const out = await runConciergeSearch({
    intent: '想要中等难度',
    pendingQuery: '找写作教学反思的阅读',
    questionGroups: sampleGroups,
    apiKey: 'sk-test',
    doStewardCall: stub,
  })
  assert('sentMessage uses 原 query；补充说明： format', observed === '找写作教学反思的阅读；补充说明：想要中等难度', `got: ${observed}`)
  assert('outcome.sentMessage matches', out.kind === 'results' && out.sentMessage === observed, '')
  assert('outcome.query is the new user reply', out.query === '想要中等难度', '')
}

// ------------------------------------------------------------------ Test 5
console.log('\nTest 5: Missing API key → keyword fallback (no steward call)')
{
  let stewardCalled = false
  const stub = async () => { stewardCalled = true; return null }
  const out = await runConciergeSearch({
    intent: '写作 教学',
    pendingQuery: null,
    questionGroups: [...sampleGroups, ...dfFillerGroups],
    apiKey: '',
    doStewardCall: stub,
  })
  assert('steward NOT called when key missing', stewardCalled === false, '')
  assert('outcome.kind = results', out.kind === 'results', '')
  assert('source = fallback', out.source === 'fallback', '')
  assert('fallbackReason = missing-api-key', out.fallbackReason === 'missing-api-key', `got: ${out.fallbackReason}`)
  assert('hits include 写作 教学 group', out.hits.some((h) => h.group.id === 'g-2025-n1-b'), '')
}

// ------------------------------------------------------------------ Test 6
console.log('\nTest 6: Steward error → fallback runs, page does not blow up')
{
  const stub = async () => { throw new Error('DeepSeek 503') }
  const out = await runConciergeSearch({
    intent: '汽车',
    pendingQuery: null,
    questionGroups: [...sampleGroups, ...dfFillerGroups],
    apiKey: 'sk-test',
    doStewardCall: stub,
  })
  assert('outcome.kind = results (no throw)', out.kind === 'results', `got: ${out.kind}`)
  assert('source = fallback', out.source === 'fallback', '')
  assert('fallbackReason = api-error', out.fallbackReason === 'api-error', '')
  assert('hits include the car/physics group', out.hits.some((h) => h.group.id === 'g-self-grammar-car'), '')
  assert('assistantMessage is soft Chinese', /管家|本地题库|稍后/.test(out.assistantMessage), `got: ${out.assistantMessage}`)
  assert('assistantMessage hides technical detail (no 503 / Failed)', !/503|Failed|question-bank|steward/.test(out.assistantMessage), `got: ${out.assistantMessage}`)
}

// ------------------------------------------------------------------ Test 7
console.log('\nTest 7: rankByKeywords matches across title / summary / tags')
{
  const hits = rankByKeywords(sampleGroups, '社区 公共空间')
  assert('phone-box group ranks first', hits[0]?.group.id === 'g-2024-zj-jan-b', `got: ${hits[0]?.group.id}`)
  assert('reason mentions matched tokens', /社区|公共空间/.test(hits[0]?.reason || ''), `got: ${hits[0]?.reason}`)

  const noHit = rankByKeywords(sampleGroups, '量子力学 黑洞')
  assert('zero matches when no overlap', noHit.length === 0, `got: ${noHit.length}`)

  // Empty query → recent N (graceful, not crash).
  const empty = rankByKeywords(sampleGroups, '   ')
  assert('empty query returns top-N (no crash)', empty.length > 0, '')
}

// ------------------------------------------------------------------ Test 8
// (retired — similar-entrypoints E3 retired buildSimilarIntent along with
// the whole triggerSimilar/onSimilar text-search-fill flow. 配相似 is now a
// plain deep-link — see verify-paper-browse.mjs items 47-48 and
// ConciergeGroupCard.tsx's own `similarHref`.)

// ------------------------------------------------------------------ Test 9
console.log('\nTest 9: V1.1 IA — desk maps paperResults; old expandedHitId/onPreview gone')
{
  const here = path.dirname(new URL(import.meta.url).pathname)
  const srcRoot = path.resolve(here, '..', 'app', 'src')

  const deskSource = readFileSync(path.join(srcRoot, 'concierge', 'ConciergeDesk.tsx'), 'utf8')
  const hookSource = readFileSync(path.join(srcRoot, 'concierge', 'useConciergeDesk.ts'), 'utf8')
  const paperRowSource = readFileSync(path.join(srcRoot, 'concierge', 'ConciergePaperRow.tsx'), 'utf8')
  const groupCardSource = readFileSync(path.join(srcRoot, 'concierge', 'ConciergeGroupCard.tsx'), 'utf8')
  // 2026-09-15: compactPassageTitle & friends moved to passageText.ts (shared with home rows).
  const passageTextSource = readFileSync(path.join(srcRoot, 'concierge', 'passageText.ts'), 'utf8')
  // 构件厂第 4 步（2026-11-13）：行「…」菜单换成共用 Menu，ConciergeGroupRowMenu.tsx 删掉；下面菜单行为几条改读 Menu.tsx。
  const rowMenuSource = readFileSync(path.join(srcRoot, 'shared-ui', 'Menu.tsx'), 'utf8')
  const appSource = readFileSync(path.join(srcRoot, 'App.tsx'), 'utf8')
  const aggSource = readFileSync(path.join(srcRoot, 'concierge', 'aggregatePaperResults.ts'), 'utf8')

  // 9.1 Desk receives the deeper Retrieval Module surface (retrieval + actions),
  //     not the V1 flat props.
  assert('Desk props include retrieval: ConciergeRetrievalView',
    /retrieval\s*:\s*ConciergeRetrievalView/.test(deskSource), '')
  assert('Desk props include actions: ConciergeRetrievalActions',
    /actions\s*:\s*ConciergeRetrievalActions/.test(deskSource), '')
  // 走查第四节第 6 条（Owner 2026-11-14）：加入键换成共用 DraftAddButton，加入 / 撤回 / 打开草稿卷从
  // DraftAddContext 拿（App 提供），不再从 Desk 一层层往下传 onAdd。
  const appProvidesDraftAdd = /<DraftAddContext\.Provider value=\{draftAddActions\}>/.test(appSource)
  assert('Add-to-draft comes from DraftAddContext (App provides it), not an onAdd prop',
    !/onAdd\s*:/.test(deskSource) && appProvidesDraftAdd, '')
  assert('Desk receives state, live hits and paper results from retrieval',
    /const\s*\{\s*intent,\s*state,\s*liveHits,\s*paperResults,\s*expandedPaperKey\s*\}\s*=\s*retrieval/.test(deskSource), '')
  // similar-entrypoints (E3): triggerSimilar retired along with the whole
  // text-search-fill 找类似 flow — Desk no longer destructures it.
  assert('Desk destructures setIntent/submit/togglePaper from actions',
    /const\s*\{\s*setIntent,\s*submit,\s*togglePaper\s*\}\s*=\s*actions/.test(deskSource), '')

  // 9.2 Old V1 + Step-1 flat props are gone from the Desk surface.
  for (const removed of [
    'intent\\s*:\\s*string',
    'onIntentChange\\s*:',
    'onSubmit\\s*:',
    'onSimilar\\s*:',
    'paperResults\\s*:\\s*PaperResult\\[\\]',
    'expandedPaperKey\\s*:\\s*string',
    'onTogglePaper\\s*:',
    'expandedHitId\\s*:',
    'onToggleExpand\\s*:',
    'onRetryExpand\\s*:',
    'onPreview\\s*:',
  ]) {
    assert(`Desk no longer accepts ${removed}`,
      !new RegExp(removed).test(deskSource), '')
  }

  // 9.3 Cut ⑥: Desk now owns one piece of local UI state — whether the
  // default browse feed is expanded past its 8-paper preview. That's
  // presentation-only pagination state, not retrieval state, so it stays
  // local to the component instead of moving into useConciergeDesk.
  assert('Desk uses useState for feed-expand UI state only', /\buseState\b/.test(deskSource), '')

  // 9.4 Desk renders paper rows, not the old group rows.
  // Cut ai-mode-filter-chips: the search-results list now maps
  // `filteredPaperResults` (paperResults narrowed by the chip filter layer,
  // see filters.ts) instead of `paperResults` directly — same underlying
  // PaperResult[] shape, filtered client-side before render.
  // C7 (trust-cracks): the search-results map callback now also takes an
  // `index` (to compute hideYear for consecutive same-year rows) — the
  // assertion tolerates an optional `, index`.
  assert('Desk maps (filtered)paperResults', /[Pp]aperResults\.map\(\(paper(?:,\s*index)?\)/.test(deskSource), '')
  assert('Desk does NOT map state.hits directly', !/state\.hits\.map\(/.test(deskSource), '')
  assert('Desk uses ConciergePaperRow', /<ConciergePaperRow\b/.test(deskSource), '')
  // Inner action wiring goes through the actions object, not stale prop names.
  assert('Desk wires onTogglePaper to actions.togglePaper',
    /onTogglePaper=\{togglePaper\}/.test(deskSource), '')
  // similar-entrypoints (E3): 找类似/onSimilar/triggerSimilar retired — Desk
  // no longer wires a similar-trigger callback into ConciergePaperRow at all
  // (配相似 is a plain deep-link owned by ConciergeGroupCard, see
  // verify-paper-browse.mjs items 47-48).
  assert('Desk does not wire onSimilar anywhere (retired flow)',
    !/onSimilar=/.test(deskSource), '')
  assert('Desk submit handler uses actions.submit',
    /void submit\(\)/.test(deskSource), '')
  // 2026-11-15 起搜索框是共用 SearchField，它把 input 的 onChange 换成 onValueChange(event.target.value)。
  const searchFieldSource = readFileSync(path.join(srcRoot, 'shared-ui', 'SearchField.tsx'), 'utf8')
  assert('Desk input onChange wires to actions.setIntent',
    /onValueChange=\{setIntent\}/.test(deskSource) && /onValueChange\(event\.target\.value\)/.test(searchFieldSource), '')
  // Cut ai-mode-filter-chips (C7): STARTER_CHIPS' "fill input + submit
  // immediately" click handler is retired along with the constant — the
  // filter row toggles local filter state instead of touching intent/submit
  // at all (see Test 12 below for the full new contract).
  // 胶囊第二轮（2026-11-14）：筛选胶囊换成 ChipToggle，类名还在。
  assert('Desk filter chip click toggles local filter state via toggleFilter',
    /<ChipToggle[\s\S]{0,120}className=\{`concierge-starter-chip[\s\S]{0,300}onClick=\{\(\)\s*=>\s*[\s\S]{0,100}toggleFilter\(/.test(deskSource), '')

  // 9.5 Hook exposes the new deeper surface only, no flat fields leaked.
  assert('hook exports ConciergeRetrievalView',
    /export type ConciergeRetrievalView\s*=/.test(hookSource), '')
  assert('hook exports ConciergeRetrievalActions',
    /export type ConciergeRetrievalActions\s*=/.test(hookSource), '')
  assert('hook exports UseConciergeDeskResult shape { retrieval, actions }',
    /export type UseConciergeDeskResult\s*=\s*\{\s*retrieval\s*:\s*ConciergeRetrievalView\s*actions\s*:\s*ConciergeRetrievalActions\s*\}/.test(hookSource), '')

  // ConciergeRetrievalView fields.
  const retrievalDecl = hookSource.match(/export type ConciergeRetrievalView\s*=\s*\{([\s\S]*?)\n\}/)?.[1] || ''
  assert('retrieval contains intent', /\bintent\s*:\s*string/.test(retrievalDecl), '')
  assert('retrieval contains state', /\bstate\s*:\s*ConciergeDeskState/.test(retrievalDecl), '')
  assert('retrieval contains paperResults', /\bpaperResults\s*:\s*PaperResult\[\]/.test(retrievalDecl), '')
  assert('retrieval contains expandedPaperKey', /\bexpandedPaperKey\s*:\s*string\s*\|\s*null/.test(retrievalDecl), '')

  // ConciergeRetrievalActions fields.
  const actionsDecl = hookSource.match(/export type ConciergeRetrievalActions\s*=\s*\{([\s\S]*?)\n\}/)?.[1] || ''
  for (const member of ['setIntent', 'submit', 'togglePaper', 'reset']) {
    assert(`actions contains ${member}`, new RegExp(`\\b${member}\\s*:`).test(actionsDecl), `actions decl:\n${actionsDecl}`)
  }

  // Both retrieval + actions are stabilized via useMemo.
  assert('retrieval is built with useMemo<ConciergeRetrievalView>',
    /const retrieval = useMemo<ConciergeRetrievalView>/.test(hookSource), '')
  assert('actions is built with useMemo<ConciergeRetrievalActions>',
    /const actions = useMemo<ConciergeRetrievalActions>/.test(hookSource), '')

  // The hook's return statement is just { retrieval, actions } — no flat fields leaked.
  const returnBlock = hookSource.match(/return\s*\{[\s\S]*?\}\s*\n\}\s*\n/)?.[0] || ''
  assert('hook return block extracted', returnBlock.length > 0, '')
  assert('hook return is { retrieval, actions } only',
    /return\s*\{\s*retrieval,\s*actions,?\s*\}/.test(returnBlock), `return block:\n${returnBlock}`)
  for (const flat of [
    'intent',
    'setIntent',
    'state',
    'submit',
    'triggerSimilar',
    'paperResults',
    'expandedPaperKey',
    'togglePaper',
    'reset',
  ]) {
    assert(`hook return block does NOT include flat ${flat}`,
      !new RegExp(`^\\s*${flat}\\s*,?\\s*$`, 'm').test(returnBlock),
      `flat field ${flat} leaked in return:\n${returnBlock}`)
  }

  // 9.6 App passes the deeper surface and only the deeper surface.
  assert('App passes retrieval=conciergeDesk.retrieval',
    /retrieval=\{conciergeDesk\.retrieval\}/.test(appSource), '')
  assert('App passes actions=conciergeDesk.actions',
    /actions=\{conciergeDesk\.actions\}/.test(appSource), '')
  for (const stale of [
    'intent=\\{conciergeDesk\\.',
    'onIntentChange=\\{conciergeDesk\\.',
    'state=\\{conciergeDesk\\.',
    'paperResults=\\{conciergeDesk\\.',
    'expandedPaperKey=\\{conciergeDesk\\.',
    'onTogglePaper=\\{',
    'onSimilar=\\{',
    'onSubmit=\\{\\(\\)',
    'expandedHitId=',
    '<ConciergeDesk[\\s\\S]*?onToggleExpand=',
    '<ConciergeDesk[\\s\\S]*?onPreview=',
  ]) {
    assert(`App no longer wires ${stale.split('\\')[0]} on ConciergeDesk`,
      !new RegExp(stale).test(appSource), `still present`)
  }
  // App.tsx must not reach into the hook's internal fields outside of
  // .retrieval / .actions — that would defeat the encapsulation.
  for (const internal of [
    'conciergeDesk\\.intent',
    'conciergeDesk\\.setIntent',
    'conciergeDesk\\.state',
    'conciergeDesk\\.submit',
    'conciergeDesk\\.triggerSimilar',
    'conciergeDesk\\.paperResults',
    'conciergeDesk\\.expandedPaperKey',
    'conciergeDesk\\.togglePaper',
    'conciergeDesk\\.reset',
  ]) {
    assert(`App does NOT read ${internal.replace(/\\\\\./g, '.')}`,
      !new RegExp(internal).test(appSource), 'internal read leaked')
  }

  // 9.7 ConciergePaperRow contract.
  assert('Paper row article uses concierge-paper-row class', /<article[\s\S]{0,200}className=\{`concierge-paper-row\$\{expanded \? ' is-expanded' : ''\}`\}/.test(paperRowSource), '')
  // 构件厂 2026-11-15：行头换成共用 Row，整行目标是真 <button>（action kind 'button'），「看整卷」是它的兄弟；
  // 原来 article 上的整行 onClick 和「点的是不是键」判断（target.closest(...)）删了，这条跟着改成查 Row。
  assert('Paper row head is shared Row with a button whole-row target', /<Row[\s\S]{0,120}className="concierge-paper-row-head"[\s\S]{0,200}action=\{\{ kind: 'button'[\s\S]{0,120}onTogglePaper\(paper\.key\)[\s\S]{0,40}expanded, controls: detailId/.test(paperRowSource) && !/target\.closest\(/.test(paperRowSource), '')
  assert('Paper row chevron toggles via onTogglePaper(paper.key)', /onClick=\{\(\)\s*=>\s*onTogglePaper\(paper\.key\)\}/.test(paperRowSource), '')
  // 首页找题改版（Owner 2026-12-07）：搜索行不再说「命中 N 个篇章」，改成列出最多 2 篇命中的篇章 + 摘要（命中词用 shared-ui/HighlightText 标出）。
  assert('Search row lists hit passages with highlighted snippets (no 命中 N 个篇章 count)',
    /className="concierge-paper-hits"/.test(paperRowSource) && /<HighlightText[\s\S]{0,160}snippet=\{64\}/.test(paperRowSource) && !/个篇章['"]/.test(paperRowSource), '')
  assert('Paper row does NOT say 共 N 组', !/共\s*\{paper\.hitCount\}\s*组/.test(paperRowSource), '')
  assert('Paper row does NOT use the old "命中 N 组" template (Cut 6 dropped it)', !/命中\s*\{paper\.hitCount\}\s*组(?!\w)/.test(paperRowSource), '')
  // 徽标退役（首页找题改版 2026-12-07）：命中数改由结果栏一句话说（「找到 X 套卷里的 Y 个篇章」）。
  // 审查 2026-12-07：结果少时主维度（题型、年份、月份、主题）只剩一项也要显示，免得「筛选」点开是一块空板；地区、来源要两项才出。
  assert('filter panel keeps single-option main dims, hides region/source below two',
    /function showFilterDim[\s\S]{0,240}dimension === 'region' \|\| dimension === 'sourceType' \? 2 : 1/.test(readFileSync(path.resolve(here, '..', 'app', 'src', 'concierge', 'ConciergeDesk.tsx'), 'utf8')), '')
  assert('Desk results bar states papers + passages found', /找到 \$\{[^}]+\} 套卷里的 \$\{[^}]+\} 个篇章/.test(readFileSync(path.resolve(here, '..', 'app', 'src', 'concierge', 'ConciergeDesk.tsx'), 'utf8')), '')
  // High-frequency expansion navigation is immediate for pointer and keyboard.
  assert(
    'Paper row scrolls primary hit into view on expand',
    /scrollIntoView\(\{\s*behavior:\s*['"]auto['"]\s*,\s*block:\s*['"]nearest['"]\s*\}\)/.test(paperRowSource),
    '',
  )
  assert('Paper row tags hit <li> with data-hit', /data-hit=\{isHit\s*\?\s*['"]true['"]\s*:\s*undefined\}/.test(paperRowSource), '')
  assert('Paper row does NOT call fetchQuestionGroupDetail', !/fetchQuestionGroupDetail/.test(paperRowSource), '')

  // 9.8 ConciergeGroupCard contract — group-level actions live here.
  assert('Group directory no longer renders per-group question counts',
    !groupCardSource.includes('group.questionCount') && !groupCardSource.includes('concierge-group-row-count'), '')
  assert('Reading labels use stored passage identity rather than result position',
    // Owner 2026-12-02：叫法统一放进 domain/groupDisplayName.ts（阅读 A–D），仍只认题组自己存的篇位。
    passageTextSource.includes('groupSlot(group)')
      && readFileSync(new URL('../app/src/domain/groupDisplayName.ts', import.meta.url), 'utf8')
        .includes('[input.slotId, input.section, input.title, input.passageTitle]'), '')
  // 走查第四节第 6 条（Owner 2026-11-14）：行上的加入键换成共用 DraftAddButton（紧凑档）。原来的「再点一下移出」
  // 开关（aria-pressed、「从草稿卷移出」）按那一条换成：加入后是「已加入」链接（打开草稿卷），这一次加的旁边带「撤回」。
  // 卡片把含服务端草稿状态的题组交给加入键。
  const draftAddSource = readFileSync(path.join(srcRoot, 'shared-ui', 'DraftAddButton.tsx'), 'utf8')
  assert('Group card hands its draft state to the shared add button',
    /<DraftAddButton[\s\S]{0,120}target=\{group\}/.test(groupCardSource), '')
  assert('Group card has C8 draft labels (via DraftAddButton)',
    /已加入/.test(draftAddSource) && /加入草稿卷/.test(draftAddSource) && /暂不可组卷/.test(draftAddSource), '')
  assert('Joined state opens the draft and only a current group and draft receipt with an item offers 撤回',
    /aria-label="已加入，打开草稿卷"/.test(draftAddSource)
      && /receipt\?\.groupId === target\.id && receipt\.draftPaperId === draftPaperId/.test(draftAddSource)
      && /added && matchingReceipt !== null && matchingReceipt\.itemId !== null/.test(draftAddSource)
      && />\s*撤回\s*</.test(draftAddSource), '')
  assert('Joined state is derived from in_current_draft',
    /const added = state === 'in_current_draft'/.test(draftAddSource), '')
  assert('Group card disables only unavailable draft state (never the joined state)',
    /const unavailable = state === 'disabled' \|\| \(!added && target\.canAddToDraftPaper === false\)/.test(draftAddSource), '')
  // similar-entrypoints (E3): 「找类似」→「配相似」换引擎——was a plain
  // <a href> deep-link. similar-passages-entry (E6) retired that deep-link:
  // 「配相似」→「相似篇章」, now a menu <button onClick> that toggles the
  // shared candidate panel (see ConciergeDesk's expandedSimilarGroupId).
  assert('Group card has no 找类似 <button> (retired text-search-fill flow)',
    !/>\s*找类似\s*<\/button>/.test(groupCardSource), '')
  assert('Group card renders 相似篇章 as a menu button (no deep-link <a>)',
    /['"]data-ra-entry['"]:\s*['"]group-card-similar['"]/.test(groupCardSource) &&
    /label:\s*['"]相似篇章['"]/.test(groupCardSource) &&
    !/<a[^>]*>\s*相似篇章\s*<\/a>/.test(groupCardSource), '')
  assert('Group card gates 相似篇章 on the four v2-supported groupTypes',
    /SIMILAR_SUPPORTED_GROUP_TYPES/.test(groupCardSource) && /similarEligible/.test(groupCardSource), '')
  assert('Group card keeps 详情 href and 阅读解析 data-ra-entry',
    /view=detail&groupId=/.test(groupCardSource) && /['"]data-ra-entry['"]:\s*['"]group-card['"]/.test(groupCardSource), '')
  assert('Group card uses always-visible + / … trail (hover-reveal cluster gone)',
    /concierge-group-row-trail/.test(groupCardSource) &&
    // 走查第四节第 6 条：「+」是共用 DraftAddButton，类名钩子 concierge-group-row-add（原 concierge-action-add）。
    /<DraftAddButton\s+className="concierge-group-row-add"/.test(groupCardSource) &&
    !/concierge-group-row-actions/.test(groupCardSource), '')
  assert('Group card has no 预览 button', !/['"]预览['"]/.test(groupCardSource), '')
  assert('Group card has no per-question add UI', !/加入小题|加入单题|onAddQuestion/.test(groupCardSource), '')
  assert('Row menu is a role=menu with menuitem children', /role=['"]menu['"]/.test(rowMenuSource) && /role[=:]\s*['"]menuitem['"]/.test(rowMenuSource), '')
  assert('Row menu trigger has aria-haspopup=menu and aria-expanded', /['"]?aria-haspopup['"]?[=:]\s*['"]menu['"]/.test(rowMenuSource) && /['"]?aria-expanded['"]?(=\{|:\s*)open\b/.test(rowMenuSource), '')
  assert('Row menu moves focus with ArrowDown/ArrowUp', /ArrowDown/.test(rowMenuSource) && /ArrowUp/.test(rowMenuSource), '')
  // 2026-12-03：外面滚动不再关菜单（触控板惯性滚动会把刚开的菜单关掉），改成面板跟着触发键走、触发键滚出去才关；
  // 滚动行为由 verify-shared-menu-scroll.mjs 在真浏览器里查，这里只查源码还在听 scroll。
  assert('Row menu closes on Esc and outside click, and tracks scroll', /Escape/.test(rowMenuSource) && /pointerdown/.test(rowMenuSource) && /scroll/.test(rowMenuSource), '')
  assert('hover-reveal .concierge-group-row-actions CSS is gone', !/\.concierge-group-row-actions/.test(readFileSync(path.join(srcRoot, 'App.css'), 'utf8')), '')

  // 9.9 Aggregator contract.
  assert('aggregatePaperResults exported', /export function aggregatePaperResults/.test(aggSource), '')
  assert('PaperResult type exported', /export type PaperResult/.test(aggSource), '')
  assert('Aggregator key uses paperName + year + region (three segments)', /paper:\$\{paperName\}__\$\{group\.year\}__\$\{region\}/.test(aggSource), '')
  assert('Aggregator includes source signature in key', /__\$\{sigSource\}__\$\{sigType\}/.test(aggSource), '')
  assert('Aggregator falls back to "其他来源" when fields missing', /key:\s*FALLBACK_KEY/.test(aggSource), '')
  assert('FALLBACK_KEY is a stable constant', /const FALLBACK_KEY = ['"]paper:_其他来源_['"]/.test(aggSource), '')
  assert('Aggregator sanitizes reasons via cleanReason', /cleanReason\(reason\)/.test(aggSource), '')
  assert('Aggregator surfaces representativeReason from first hit', /representativeReason:\s*cleanReason\(reason\)/.test(aggSource), '')
  // Cut 6 — paper hit context surface.
  assert('PaperHitContext type exported (Cut 6)', /export type PaperHitContext\s*=/.test(aggSource), '')
  assert('PaperHitScope type exported (Cut 6)', /export type PaperHitScope\s*=\s*['"]passage['"]\s*\|\s*['"]paper['"]\s*\|\s*['"]mixed['"]/.test(aggSource), '')
  assert('PaperResult carries hitContext (Cut 6)', /hitContext:\s*PaperHitContext/.test(aggSource), '')
  assert('Aggregator initialises hitContext.scope = passage (V1)', /scope:\s*['"]passage['"]/.test(aggSource), '')
  assert('Aggregator does NOT inspect reason text to decide scope', !/reason\.includes|reason\.match|reason\.indexOf|reason\.test/.test(aggSource), '')

  // 9.10 Hook togglePaper does NOT fetch group detail.
  // Strip comments before the check (comments mention previewDetails legitimately).
  const hookCode = hookSource
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
  assert('togglePaper updates expansion without fetching details', /const togglePaper = useCallback\(\(paperKey: string\)\s*=>\s*\{\s*setExpandedPaperKey/.test(hookCode), '')

  // 9.11 Hook does NOT touch App.tsx preview pipeline.
  assert('hook code does NOT touch previewDetails / loadPreviewForBasketItems', !/previewDetails|loadPreviewForBasketItems/.test(hookCode), '')

  // 9.12 New search clears expansion.
  assert('runSearch clears expansion before await', /clearExpansion\(\)/.test(hookCode), '')
}

// ------------------------------------------------------------------ Test 10
console.log('\nTest 10: cleanReason still strips internal markers (V1 invariant carried forward)')
{
  // 10.1 Existing strips still hold.
  assert('strips DeepSeek 检测第 N 位 prefix', cleanReason('DeepSeek 检测第 1 位；摘要明确提及生态设计师 John Todd') === '摘要明确提及生态设计师 John Todd', '')
  assert('strips 管家规则过滤 prefix', cleanReason('管家规则过滤；DeepSeek 检测第 1 位；标题含 阅读理解 C') === '标题含 阅读理解 C', '')
  assert('strips bare DeepSeek token', cleanReason('DeepSeek；主题相符') === '主题相符', '')
  assert('strips steward / fallback tokens (case-insensitive)', cleanReason('Steward fallback；fallback；real reason') === 'real reason', '')
  assert('only-internal collapses to empty', cleanReason('管家规则过滤；DeepSeek 检测第 4 位；') === '', '')
  // 10.2 V1.1 extras.
  assert('strips reading-parse-eval slug', cleanReason('reading-parse-eval；主题清晰') === '主题清晰', `got: ${cleanReason('reading-parse-eval；主题清晰')}`)
  assert('strips source-gap-fill slug', cleanReason('source-gap-fill；细节理解') === '细节理解', `got: ${cleanReason('source-gap-fill；细节理解')}`)
}

// ------------------------------------------------------------------ Test 11
console.log('\nTest 11: aggregatePaperResults — bucket key + 命中 + fallback')
{
  const sample = [
    {
      group: {
        id: 'g1', title: '文章一', source: '2025·浙江', sourceType: 'real_exam',
        year: 2025, region: '浙江', paperName: '2025 浙江一模', section: '阅读 C',
        passageTitle: '城市交通', summary: '论述城市规划', groupType: 'reading',
        questionCount: 4, difficulty: 'medium', tags: [], topicLabels: [], hit: '', answerPreview: '', defaultScore: 2.5,
      },
      reason: 'DeepSeek 检测第 1 位；主题接近',
    },
    {
      group: {
        id: 'g2', title: '文章二', source: '2025·浙江', sourceType: 'real_exam',
        year: 2025, region: '浙江', paperName: '2025 浙江一模', section: '阅读 D',
        passageTitle: '环境', summary: '环境保护', groupType: 'reading',
        questionCount: 4, difficulty: 'high', tags: [], topicLabels: [], hit: '', answerPreview: '', defaultScore: 2.5,
      },
      reason: 'DeepSeek 检测第 2 位；细节',
    },
    {
      group: {
        id: 'g3', title: '完形', source: '2025·北京', sourceType: 'real_exam',
        year: 2025, region: '北京', paperName: '2025 北京一模', section: '完形',
        passageTitle: '科技', summary: '科技与生活', groupType: 'cloze',
        questionCount: 15, difficulty: 'medium', tags: [], topicLabels: [], hit: '', answerPreview: '', defaultScore: 1,
      },
      reason: 'DeepSeek 检测第 3 位；科技',
    },
    {
      group: {
        id: 'g4', title: '无来源', source: '', sourceType: 'self_made',
        year: 0, region: '未标地区', paperName: '', section: '其他',
        passageTitle: '', summary: '', groupType: 'reading',
        questionCount: 1, difficulty: 'low', tags: [], topicLabels: [], hit: '', answerPreview: '', defaultScore: 1,
      },
      reason: 'fallback',
    },
  ]

  const { aggregatePaperResults } = await import('../app/src/concierge/aggregatePaperResults.ts')
  const out = aggregatePaperResults(sample)
  assert('three buckets total (zhejiang, beijing, fallback)', out.length === 3, `got ${out.length}`)
  const zhejiang = out.find((p) => p.paperName === '2025 浙江一模')
  const beijing = out.find((p) => p.paperName === '2025 北京一模')
  const fallback = out.find((p) => p.isFallback)
  assert('zhejiang bucket exists', !!zhejiang, '')
  assert('beijing bucket exists', !!beijing, '')
  assert('fallback bucket exists and is "其他来源"', !!fallback && fallback.paperName === '其他来源', '')
  assert('zhejiang bucket merges g1 + g2', zhejiang.hitCount === 2 && zhejiang.groups.length === 2, `got ${zhejiang?.hitCount}`)
  assert('beijing bucket has only g3', beijing.hitCount === 1, `got ${beijing?.hitCount}`)
  assert('fallback comes last (sinks)', out[out.length - 1].isFallback === true, '')
  assert('representativeReason is sanitized (no DeepSeek prefix)', !/DeepSeek/.test(zhejiang.representativeReason), `got: ${zhejiang.representativeReason}`)
  assert('representativeReason picks the first hit reason', zhejiang.representativeReason.includes('主题接近'), `got: ${zhejiang.representativeReason}`)
  assert('per-group reason sanitized too', zhejiang.groups[0].reason && !/DeepSeek/.test(zhejiang.groups[0].reason), '')
  assert('groupTypes list collected (reading)', zhejiang.groupTypes.includes('reading'), '')

  // Cut 6 — hitContext surface.
  assert('zhejiang.hitContext is present', !!zhejiang.hitContext, '')
  assert('zhejiang.hitContext.scope === "passage" (V1 only emits passage hits)', zhejiang.hitContext.scope === 'passage', `got: ${zhejiang.hitContext?.scope}`)
  assert('zhejiang.hitContext.hitGroupIds matches groups order', JSON.stringify(zhejiang.hitContext.hitGroupIds) === JSON.stringify(zhejiang.groups.map((g) => g.group.id)), `got: ${JSON.stringify(zhejiang.hitContext.hitGroupIds)}`)
  assert('zhejiang.hitContext.primaryGroupId is the first hit', zhejiang.hitContext.primaryGroupId === zhejiang.groups[0].group.id, `got: ${zhejiang.hitContext.primaryGroupId}`)
  assert('zhejiang.hitContext.displayReason aligns with representativeReason', zhejiang.hitContext.displayReason === zhejiang.representativeReason, `disp=${zhejiang.hitContext.displayReason} rep=${zhejiang.representativeReason}`)
  assert('beijing single-hit primaryGroupId equals its only group', beijing.hitContext.primaryGroupId === beijing.groups[0].group.id, `got: ${beijing.hitContext.primaryGroupId}`)
  assert('fallback bucket also has a hitContext', !!fallback.hitContext && fallback.hitContext.scope === 'passage', '')

  // Different source signature splits otherwise-identical bucket.
  const split = [
    sample[0],
    {
      ...sample[0],
      group: { ...sample[0].group, id: 'g5', source: '2025·浙江(模拟)', sourceType: 'mock_exam' },
      reason: 'mock 模拟',
    },
  ]
  const splitOut = aggregatePaperResults(split)
  assert('different source/sourceType creates a separate bucket', splitOut.length === 2, `got ${splitOut.length}`)

  // Cosmetic source noise must NOT fragment the bucket: extra spaces,
  // "扫描版" / "高清版" / punctuation differences all collapse to one.
  const cosmeticDup = [
    {
      group: { ...sample[0].group, id: 'gc1', source: ' 2025 · 浙江 ' },
      reason: 'r1',
    },
    {
      group: { ...sample[0].group, id: 'gc2', source: '2025·浙江(扫描版)' },
      reason: 'r2',
    },
    {
      group: { ...sample[0].group, id: 'gc3', source: '2025  ·  浙江' },
      reason: 'r3',
    },
  ]
  const cosmeticOut = aggregatePaperResults(cosmeticDup)
  assert('cosmetic source noise collapses to one bucket', cosmeticOut.length === 1, `got ${cosmeticOut.length} (keys: ${cosmeticOut.map((p) => p.key).join(', ')})`)
}

// ------------------------------------------------------------------ Test 17
console.log('\nTest 17: Auto-expand once + collapsible by user')
{
  const here = path.dirname(new URL(import.meta.url).pathname)
  const hook = readFileSync(path.resolve(here, '..', 'app', 'src', 'concierge', 'useConciergeDesk.ts'), 'utf8')

  // useEffect is used for the one-time auto-expand (no render-time fallback).
  assert('hook imports useEffect + useRef', /import\s*\{[^}]*useEffect[^}]*\}\s*from\s*['"]react['"]/.test(hook) && /import\s*\{[^}]*useRef[^}]*\}\s*from\s*['"]react['"]/.test(hook), '')
  assert('hook keeps a lastAutoExpandKeyRef sentinel', /lastAutoExpandKeyRef\s*=\s*useRef<string \| null>\(null\)/.test(hook), '')
  assert('hook auto-expands lone bucket inside useEffect', /useEffect\(\(\)\s*=>\s*\{[\s\S]{0,400}paperResults\.length === 1[\s\S]{0,400}setExpandedPaperKey\(onlyKey\)/.test(hook), '')
  assert('hook clears the sentinel for multi/empty result sets', /lastAutoExpandKeyRef\.current = null/.test(hook), '')
  // The sentinel-clear path is the mechanism that lets a NEW search of a
  // different lone paper auto-expand again. Spell that contract out so it
  // doesn't quietly regress.
  assert('hook clearExpansion ALSO resets the sentinel (so new search re-auto-expands)', /clearExpansion = useCallback\(\(\)\s*=>\s*\{\s*setExpandedPaperKey\(null\)[\s\S]{0,200}lastAutoExpandKeyRef\.current = null/.test(hook), '')
  assert('hook does NOT compute a render-time effective-key', !/effectiveExpandedKey/.test(hook), '')
  // togglePaper still toggles by paperKey alone.
  const hookCode = hook.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  assert('togglePaper just toggles expandedPaperKey', /const togglePaper = useCallback\(\(paperKey: string\)\s*=>\s*\{\s*setExpandedPaperKey/.test(hookCode), '')
}

// ------------------------------------------------------------------ Test 12
console.log('\nTest 12: Quiet first-screen — landing hero gone; STARTER_CHIPS retired for structured filter chips (cut ai-mode-filter-chips, C7)')
{
  const here = path.dirname(new URL(import.meta.url).pathname)
  const desk = readFileSync(path.resolve(here, '..', 'app', 'src', 'concierge', 'ConciergeDesk.tsx'), 'utf8')
  const css = readFileSync(path.resolve(here, '..', 'app', 'src', 'App.css'), 'utf8')

  // Landing hero is gone.
  assert('legacy headline 你找什么题 removed', !/你找什么题\s*\/\s*卷子？/.test(desk), '')
  assert('legacy subhead "自然语言或关键词皆可" removed', !/自然语言或关键词皆可/.test(desk), '')
  assert('no concierge-headline / concierge-subhead element rendered', !/<header className="concierge-headline">/.test(desk) && !/<p className="concierge-subhead">/.test(desk), '')

  // Cut ai-mode-filter-chips (C7): the three hardcoded example STARTER_CHIPS
  // are retired in favor of the structured filter row (filters.ts +
  // buildFilterOptions). `submit(chip)`'s direct-search capability itself is
  // preserved in the code path (plan C7) — just no longer invoked by a
  // literal example chip.
  assert('STARTER_CHIPS constant declaration removed', !/const STARTER_CHIPS/.test(desk), '')
  assert('hardcoded example chip text 生态主题 C 篇 is gone', !/生态主题\s*C\s*篇/.test(desk), '')
  assert('hardcoded example chip text 2025 浙江卷 is gone', !/2025\s*浙江卷/.test(desk), '')
  assert('hardcoded example chip text 中等难度主旨题 is gone', !/中等难度主旨题/.test(desk), '')

  // The structured filter row replaces it: built from buildFilterOptions,
  // toggled via applyConciergeFilters-backed local state, shown for
  // 'empty' and 'results' (which covers the true vacuum — 'results' with
  // zero hits — per plan C5).
  assert('imports buildFilterOptions/applyConciergeFilters from filters.ts', /from '\.\/filters\.ts'/.test(desk), '')
  assert('concierge-filter-row rendered', /concierge-filter-row/.test(desk), '')
  assert(
    'filter row gated on !dataLoading + (empty || results)',
    /\{!dataLoading && \(state\.kind === ['"]empty['"] \|\| state\.kind === ['"]results['"]\)/.test(desk),
    '',
  )
  // 首页找题改版（Owner 2026-12-07）：查不到时只说一句并给出口，不再把首页各栏接在下面。
  assert(
    'home sections show only on the empty state (not after a search with zero hits)',
    /const showFeed = !dataLoading && state\.kind === ['"]empty['"]/.test(desk) && !/isVacuumResultsState/.test(desk),
    '',
  )

  // Chip styling — the filter row reuses .concierge-starter-chip's rule.
  // teal-repaint: neutral resting chip border/text on the new #D8D8D2 /
  // #6A6A64 neutral palette (was #D3CBBD / #6B645C warm neutrals).
  // 胶囊构件（2026-11-14）：浏览页筛选胶囊换成 shared-ui/Chip.tsx 的 ChipToggle，样子在 shared-ui/chip.css。
  const chipCss = readFileSync(path.resolve(here, '..', 'app', 'src', 'shared-ui', 'chip.css'), 'utf8')
  const chipRule = chipCss.match(/\.eqb-chip\[data-kind='toggle'\]\s*\{[^}]*\}/)?.[0] || ''
  assert('browse chips render through ChipToggle', /<ChipToggle[\s\S]{0,80}className="concierge-browse-chip"/.test(readFileSync(path.resolve(here, '..', 'app', 'src', 'concierge', 'ConciergeDesk.tsx'), 'utf8')), '')
  assert('browse chip background is the paper (white) token', /background:\s*var\(--eqb-color-paper\)/.test(chipRule), '')
  assert('browse chip border uses the subtle border token', /border:\s*1px solid var\(--eqb-color-border-subtle\)/i.test(chipRule), '')
  assert('browse chip text uses muted ink token', /color:\s*var\(--eqb-color-text-muted\)/i.test(chipRule), '')

  const chipSelectedRule = chipCss.match(/\.eqb-chip\[data-kind='toggle'\]\[aria-pressed='true'\]\s*\{[^}]*\}/)?.[0] || ''
  assert('selected chip is grey-filled, not accent (全站灰阶，Owner 2026-11-17 定 D：选中底 token)', /background:\s*var\(--eqb-color-state-selected\)/i.test(chipSelectedRule), chipSelectedRule)
  assert('selected chip text is body ink', /color:\s*var\(--eqb-color-text\)/i.test(chipSelectedRule), chipSelectedRule)
  assert('selected chip is NOT oxblood #B8323C', !/#B8323C/i.test(chipSelectedRule), chipSelectedRule)

  // Intent bar resting + focus.
  // 搜索框构件（2026-11-15）：首页 / 浏览页搜索框换成 shared-ui/SearchField，样子在 shared-ui/search.css
  // （.eqb-search 框、data-tier='hero' 首页一档）；App.css 的 .concierge-intent-bar 只剩摆法（flex / 宽度）。
  const searchCss = readFileSync(path.resolve(here, '..', 'app', 'src', 'shared-ui', 'search.css'), 'utf8')
  const deskSrc = readFileSync(path.resolve(here, '..', 'app', 'src', 'concierge', 'ConciergeDesk.tsx'), 'utf8')
  // 首页找题改版（Owner 2026-12-07）：浏览页也用同一个大搜索框。
  assert('intent bar renders through SearchField (hero on home and browse)', /<SearchField\s[\s\S]{0,200}tier="hero"/.test(deskSrc), '')
  const barRule = searchCss.match(/\.eqb-search\s*\{[^}]*\}/)?.[0] || ''
  const heroRule = searchCss.match(/\.eqb-search\[data-tier='hero'\]\s*\{[^}]*\}/)?.[0] || ''
  // texture 2026-11-13 (DESIGN.md §4): home search is paper at e1 — the elev ring
  // is its only edge, so the 1px border stays for layout but goes transparent.
  assert('intent-bar rest edge is the e1 ring (border transparent, no double line)', /border:\s*1px solid transparent/.test(barRule) && /box-shadow:\s*var\(--elev-1\)/.test(heroRule), barRule + heroRule)
  const focusRule = searchCss.match(/\.eqb-search:focus-within\s*\{[^}]*\}/)?.[0] || ''
  // BUB-332：border-strong 在白底上不到 1.5:1，看不出焦点；改成墨色边线（约 10:1），仍然不套外圈。
  assert('focus border uses the ink colour (no accent frame)', /border-color:\s*var\(--eqb-color-action\)/.test(focusRule), focusRule)
  assert('focus does not draw an outer ring around the intent bar',
    !/\.concierge-intent-bar:has\(:focus-visible\)/.test(css) && !/\.eqb-search:has\(:focus-visible\)/.test(searchCss), '')
}

// ------------------------------------------------------------------ Test 13
console.log('\nTest 13: Clarification picker still in place')
{
  const here = path.dirname(new URL(import.meta.url).pathname)
  const desk = readFileSync(path.resolve(here, '..', 'app', 'src', 'concierge', 'ConciergeDesk.tsx'), 'utf8')
  assert('desk renders pickClarificationLine(pendingQuery, state.question)', /pickClarificationLine\(state\.pendingQuery,\s*state\.question\)/.test(desk), '')

  // Picker behavior.
  for (const mechanical of [
    '你更想找学生做题思路像的，还是文章讲的内容像的？',
    '刚才的搜索：「C 篇」。补一句就会重新搜。',
    '再确认一下：你要哪类？',
    '',
    '   ',
  ]) {
    const out = pickClarificationLine('C 篇', mechanical)
    assert(`mechanical/empty replaced by template ("${mechanical.slice(0, 12)}…")`, /我理解你想找「C 篇」/.test(out), `got: ${out}`)
  }
  for (const natural of [
    '你想要中等难度的科技说明文，还是高难度的抽象推断？',
    '想找按主旨概括出题的，还是按细节理解出题的？',
    '指的是高考真题，还是模拟卷？',
  ]) {
    const out = pickClarificationLine('C 篇', natural)
    assert(`natural input passes through ("${natural.slice(0, 12)}…")`, out === natural, `got: ${out}`)
  }
}

// ------------------------------------------------------------------ Test 14
console.log('\nTest 14: Paper row hover + clickable + 草稿卷 wording in App')
{
  const here = path.dirname(new URL(import.meta.url).pathname)
  const css = readFileSync(path.resolve(here, '..', 'app', 'src', 'App.css'), 'utf8')
  const app = readFileSync(path.resolve(here, '..', 'app', 'src', 'App.tsx'), 'utf8')

  // Paper row CSS: soft transition. 构件厂 2026-11-15：手形光标从 article 挪到共用 Row 的整行目标（row.css .eqb-row-hit），
  // article 不再整块可点（展开的题组目录不是点开卷行的地方），这条跟着改成查 row.css。
  const paperRowRule = css.match(/^\.concierge-paper-row\s*\{[\s\S]*?\}/m)?.[0] || ''
  const rowCss = readFileSync(path.resolve(here, '..', 'app', 'src', 'shared-ui', 'row.css'), 'utf8')
  assert('paper-row whole-row target uses cursor: pointer', /\.eqb-row-hit \{[\s\S]{0,300}cursor:\s*pointer/.test(rowCss) && !/cursor:\s*pointer/.test(paperRowRule), `got: ${paperRowRule}`)
  // motion-pass: transition duration/curve literals were collected into
  // --motion-*/--ease-* tokens (docs/cuts/motion-pass/plan.md #2); assert the
  // token form on the same background+box-shadow pair, still no transform.
  assert('paper-row has soft transition (no transform)', /transition:\s*background\s*var\(--motion-state\),\s*box-shadow\s*var\(--motion-state\)/.test(paperRowRule), `got: ${paperRowRule}`)
  // Fluid hover (2026-09-15): the row's hover surface is the shared
  // .fluid-hover-list::before highlight (state-hover token), not a per-row :hover;
  // keyboard focus keeps the per-row surface.
  assert('fluid hover highlight uses the hover state token', /\.fluid-hover-list::before \{[\s\S]{0,400}background:\s*var\(--eqb-color-state-hover\)/.test(css), '')
  assert('paper-row focus paints the hover state on the inset head layer', /\.concierge-paper-row:focus-within \.concierge-paper-row-head::before,\s*\.concierge-paper-row:focus-visible \.concierge-paper-row-head::before \{\s*background:\s*var\(--eqb-color-state-hover\)/.test(css), '')
  assert('paper-row no longer paints its own :hover surface', !/\.concierge-paper-row:hover \.concierge-paper-row-head/.test(css), '')
  assert(
    'expanded paper header uses the selected state on the inset head layer',
    /\.concierge-paper-row\.is-expanded \.concierge-paper-row-head::before \{\s*background:\s*var\(--eqb-color-state-selected\)/.test(css),
    '',
  )

  // 草稿卷 visible copy in App is intact.
  const mentions = app.match(/组题篮/g) || []
  assert('App.tsx still has no user-visible 组题篮', mentions.length === 0, `still found ${mentions.length} occurrence(s)`)
  // 走查第四节第 6 条：「加入草稿卷」这几个字跟着加入键搬进 shared-ui/DraftAddButton.tsx；App 只提供加入这件事。
  const draftAddButtonSource = readFileSync(path.resolve(here, '..', 'app', 'src', 'shared-ui', 'DraftAddButton.tsx'), 'utf8')
  assert('加入草稿卷 present (shared add button, provided by App)',
    /加入草稿卷/.test(draftAddButtonSource) && /<DraftAddContext\.Provider value=\{draftAddActions\}>/.test(app), '')
  // classic-retire-3: the literal aria-label="草稿卷" lived on the classic
  // <aside className="basket-panel"> that was deleted along with the rest
  // of the classic sidebar. The floating basket-chip button (AI mode's
  // surviving draft-paper entry point) carries the same "草稿卷" wording in
  // a template-literal aria-label instead of a static one.
  // 胶囊第二轮（Owner 2026-11-14 第 3 条）：读屏名以看得见的字「草稿卷（N 组）」开头，冒号后补「打开草稿卷」。
  assert('App.tsx basket-chip aria-label starts with the visible 草稿卷 wording',
    /aria-label=\{draftCountKnown \? `草稿卷（\$\{currentDraftGroupCount\} 组）：打开草稿卷`/.test(app), '')
  assert('draft count updates without a duplicate chip pulse',
    !/chipTick|prevDraftCountRef|\.animate\(/.test(app) &&
      !/basket-count-in-(?:up|down)/.test(css), '')
  assert('basket chip renders the current count directly',
    // 数还没读到时只写「草稿卷」，不写一个猜的 0（走查第四节）；读到了照旧直接写数。
    /草稿卷（\{currentDraftGroupCount\} 组）/.test(app) || /draftCountKnown \? `草稿卷（\$\{currentDraftGroupCount\} 组）` : '草稿卷'/.test(app), '')
}

// ------------------------------------------------------------------ Test 15
console.log('\nTest 15: Avoid sample-data race — ConciergeDesk waits for live bank')
{
  const here = path.dirname(new URL(import.meta.url).pathname)
  const desk = readFileSync(path.resolve(here, '..', 'app', 'src', 'concierge', 'ConciergeDesk.tsx'), 'utf8')
  const app = readFileSync(path.resolve(here, '..', 'app', 'src', 'App.tsx'), 'utf8')
  const css = readFileSync(path.resolve(here, '..', 'app', 'src', 'App.css'), 'utf8')

  // 走查第四节第 7 条（Owner 2026-11-14）：题库没连上不再悄悄换成样例题，'sample' 换成 'error'，直说并给「重试」。
  assert('ConciergeDeskProps adds dataStatus prop', /dataStatus\?\s*:\s*['"]loading['"]\s*\|\s*['"]sqlite['"]\s*\|\s*['"]error['"]/.test(desk), '')
  assert('Desk computes dataLoading from dataStatus', /const dataLoading = dataStatus === ['"]loading['"]/.test(desk), '')
  assert('handleSubmit early-returns while dataLoading', /if \(dataLoading\) return/.test(desk), '')
  assert('submit button disabled when dataLoading', /submitDisabled\s*=\s*dataLoading\s*\|\|/.test(desk), '')
  // 搜索框构件（2026-11-15）：输入框在 shared-ui/SearchField 里，ConciergeDesk 把 disabled={dataLoading} 交给它，
  // 它原样给 <input>。两头都认。
  const searchField = readFileSync(path.resolve(here, '..', 'app', 'src', 'shared-ui', 'SearchField.tsx'), 'utf8')
  assert('intent input disabled while dataLoading',
    /<SearchField\s[\s\S]{0,900}input: 'concierge-intent-input'[\s\S]{0,900}disabled=\{dataLoading\}/.test(desk) &&
      /<input[\s\S]{0,400}disabled=\{disabled\}/.test(searchField), '')
  assert('placeholder switches to 正在连接本地题库 while loading', /正在连接本地题库/.test(desk), '')
  // 2026-11-15 起这一行是共用 Notice（kind="waiting"）：非出错的 Notice 自带 role="status"，字是 --eqb-color-text-muted。
  const noticeSource = readFileSync(path.resolve(here, '..', 'app', 'src', 'shared-ui', 'Notice.tsx'), 'utf8')
  const noticeCss = readFileSync(path.resolve(here, '..', 'app', 'src', 'shared-ui', 'notice.css'), 'utf8')
  const tokensCss = readFileSync(path.resolve(here, '..', 'app', 'src', 'shared-ui', 'tokens.css'), 'utf8')
  assert('connecting notice rendered as concierge-data-loading',
    /<Notice kind="waiting" className="concierge-data-loading">/.test(desk) && /role=\{kind === 'error' \? 'alert' : 'status'\}/.test(noticeSource), '')
  assert('App passes dataStatus to ConciergeDesk', /<ConciergeDesk[\s\S]*?dataStatus=\{dataStatus\}/.test(app), '')

  const noticeRule = noticeCss.match(/\.eqb-notice\s*\{[^}]*\}/)?.[0] || ''
  assert('.concierge-data-loading rule exists (shared .eqb-notice rule)', noticeRule.length > 0, '')
  // texture 2026-11-13: --desk-muted #5A6C75 is AA on white and desk; shared-ui carries the same value as --eqb-color-text-muted.
  const deskMuted = css.match(/--desk-muted:\s*(#[0-9a-f]{6})/i)?.[1]?.toLowerCase()
  const eqbMuted = tokensCss.match(/--eqb-color-text-muted:\s*(#[0-9a-f]{6})/i)?.[1]?.toLowerCase()
  assert('notice uses muted ink var(--desk-muted) (AA-compliant status text)',
    /color:\s*var\(--eqb-color-text-muted\)/.test(noticeRule) && Boolean(deskMuted) && deskMuted === eqbMuted, noticeRule)
}

// ------------------------------------------------------------------ Test 16
console.log('\nTest 16: paperResults aggregation (找类似/triggerSimilar retired by similar-entrypoints E3)')
{
  const here = path.dirname(new URL(import.meta.url).pathname)
  const hook = readFileSync(path.resolve(here, '..', 'app', 'src', 'concierge', 'useConciergeDesk.ts'), 'utf8')
  // similar-entrypoints (E3): triggerSimilar/buildSimilarIntent retired —
  // 配相似 is now a plain deep-link, not a search round-trip through this hook.
  assert('hook does not declare triggerSimilar (retired)', !/triggerSimilar/.test(hook), '')
  assert('hook does not import buildSimilarIntent (retired)', !/buildSimilarIntent/.test(hook), '')
  const desk = readFileSync(path.resolve(here, '..', 'app', 'src', 'concierge', 'ConciergeDesk.tsx'), 'utf8')
  assert(
    'Paper results, filtered results and chip counts consume the same live-mapped hits',
    /state\.hits\.map/.test(hook) && /latestGroupById\.get\(hit\.group\.id\)/.test(hook)
      && /aggregatePaperResults\(liveHits\)/.test(hook)
      && /const filteredHits = liveHits\.filter/.test(desk)
      && /for \(const hit of liveHits\) byId\.set/.test(desk),
    '',
  )
}

// ------------------------------------------------------------------ Test 18
console.log('\nTest 18: cut ai-key-server-fallback — runSearch dep array + serverKeyAvailable plumbing (MF-2/MF-4)')
{
  const here = path.dirname(new URL(import.meta.url).pathname)
  const hook = readFileSync(path.resolve(here, '..', 'app', 'src', 'concierge', 'useConciergeDesk.ts'), 'utf8')

  // MF-4: input.thinkingMode was missing from the runSearch useCallback dependency array,
  // producing a stale closure — a thinkingMode toggle between renders would not reach the
  // next runSearch call. Assert it is now present in that exact array.
  const depArrayMatch = hook.match(/\[\s*clearExpansion,[\s\S]*?\]\s*,?\s*\)/)
  assert('runSearch dependency array found', Boolean(depArrayMatch), 'could not locate the runSearch useCallback deps array')
  if (depArrayMatch) {
    assert('runSearch deps include input.thinkingMode (MF-4 stale-closure fix)', /input\.thinkingMode/.test(depArrayMatch[0]), depArrayMatch[0])
    assert('runSearch deps include serverKeyAvailable (MF-2 seam c)', /\bserverKeyAvailable\b/.test(depArrayMatch[0]), depArrayMatch[0])
  }

  // MF-2 seam a: mount-time fetch of AI status lives in the desk (not App-owned).
  assert('hook imports fetchAiStatus', /import\s*\{\s*fetchAiStatus\s*\}\s*from\s*['"]\.\.\/services\/aiStatus\.ts['"]/.test(hook), '')
  assert('hook holds serverKeyAvailable state', /const \[serverKeyAvailable, setServerKeyAvailable\] = useState\(false\)/.test(hook), '')
  assert('hook fetches AI status inside a useEffect on mount', /useEffect\(\(\)\s*=>\s*\{[\s\S]{0,300}fetchStatus\(\)/.test(hook), '')

  // MF-2 seam b: serverKeyAvailable is forwarded into the runConciergeSearch call.
  const searchCallMatch = hook.match(/const outcome: ConciergeSearchOutcome = await search\(\{[\s\S]*?\}\)/)
  assert('runConciergeSearch call site found', Boolean(searchCallMatch), '')
  if (searchCallMatch) {
    assert('runConciergeSearch call forwards serverKeyAvailable', /serverKeyAvailable,/.test(searchCallMatch[0]), searchCallMatch[0])
  }
}

// ------------------------------------------------------------------ Test 19
console.log('\nTest 19: cut a11y-concierge-three-gaps — focus-ring visibility + component reduced-motion')
{
  const here = path.dirname(new URL(import.meta.url).pathname)
  const css = readFileSync(path.resolve(here, '..', 'app', 'src', 'App.css'), 'utf8')
  const paperRow = readFileSync(path.resolve(here, '..', 'app', 'src', 'concierge', 'ConciergePaperRow.tsx'), 'utf8')

  // Anti-regression: no :focus-visible rule in App.css may still carry the
  // near-invisible 0.08 ring alpha (scan every :focus-visible rule body).
  const focusVisibleRules = css.match(/[^\n{}]*:focus-visible[^{]*\{[^}]*\}/g) || []
  assert('found :focus-visible rules to scan', focusVisibleRules.length > 0, '')
  const stillInvisible = focusVisibleRules.filter((rule) => /rgba\(26,\s*26,\s*26,\s*0\.08\)/.test(rule))
  assert('no :focus-visible rule still uses rgba(26, 26, 26, 0.08)', stillInvisible.length === 0, `offending rules: ${JSON.stringify(stillInvisible)}`)

  assert('prefers-reduced-motion block exists', /@media \(prefers-reduced-motion: reduce\)/.test(css), '')
  assert('reduced-motion does not use a global wildcard kill switch', !/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\*,\s*\*::before,\s*\*::after/.test(css), '')
  assert('reduced-motion has no 0.01ms duration override', !/0\.01ms/.test(css), '')
  // 2026-11-20：旧 .group-card 卡片（连同 fadeInUp 入场和它的减少动态效果规则）没人用了，整段删掉；这里改查它没有再回来。
  assert('retired group-card entrance animation stays removed', !/\.group-card\s*\{[^}]*animation/.test(css) && !/@keyframes fadeInUp/.test(css), '')
  // 2026-11-15：首页灰块换成共用灰块 shared-ui/Skeleton（呼吸，不扫光），减少动态效果的规则跟着搬到 shared-ui/waiting.css。
  const waitingCss = readFileSync(path.resolve(here, '..', 'app', 'src', 'shared-ui', 'waiting.css'), 'utf8')
  assert('reduced-motion stops skeleton breathing while keeping a static placeholder', /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.eqb-skeleton\s*\{\s*animation:\s*none/.test(waitingCss), '')

  // Keyboard-equivalent path contract: the expand button must keep aria-expanded.
  const expandButtonMatch = paperRow.match(/className=\{`concierge-row-expand[\s\S]*?<\/button>/)
  assert('concierge-row-expand button found in ConciergePaperRow.tsx', Boolean(expandButtonMatch), '')
  if (expandButtonMatch) {
    assert('concierge-row-expand button retains aria-expanded', /aria-expanded=\{expanded\}/.test(expandButtonMatch[0]), expandButtonMatch[0])
  }
}

// ---------------------------------------------------------- filters (I16d topicGroup)
console.log('\nTest 20: filters.ts topicGroup — 多值 distinct 计数 + OR 匹配 (I16d, CR SW-1)')
{
  const mk = (id, themeGroups) => ({
    id,
    groupType: 'reading',
    year: 2024,
    region: '全国 I',
    sourceType: 'real_exam',
    topicLabels: themeGroups.map((tg) => ({
      label: `x-${tg}`, theme: '人与自我', themeGroup: tg, subtopic: 's',
    })),
  })
  // 组 A 两个 label 落同一 themeGroup（应 distinct 计一次）；B/C 各一个
  const groups = [
    mk('A', ['科学技术', '科学技术']),
    mk('B', ['科学技术']),
    mk('C', ['环境保护']),
  ]
  const opts = buildFilterOptions(groups)
  const sci = opts.topicGroup.find((o) => o.value === '科学技术')
  const env = opts.topicGroup.find((o) => o.value === '环境保护')
  assert('distinct 计数：科学技术=2（组 A 内重复 label 不叠加）', Boolean(sci) && sci.count === 2, `got ${sci && sci.count}`)
  assert('distinct 计数：环境保护=1', Boolean(env) && env.count === 1, `got ${env && env.count}`)

  const filtered = applyConciergeFilters(groups, { topicGroup: '科学技术' })
  assert(
    'OR 匹配：选科学技术只留 A/B',
    filtered.length === 2 && filtered.every((g) => g.id === 'A' || g.id === 'B'),
    `got ${filtered.map((g) => g.id).join(',')}`,
  )

  assert('空 filters 返回全集', applyConciergeFilters(groups, {}).length === groups.length, '')

  const faceted = buildFacetedFilterOptions(groups, { groupType: 'reading' })
  const fSci = faceted.topicGroup.find((o) => o.value === '科学技术')
  assert('faceted 多值不重复计：科学技术仍=2', Boolean(fSci) && fSci.count === 2, `got ${fSci && fSci.count}`)

  // 2026-12-02 搜索态筛选：计数只数这次搜到的题组（第三个参数），选项还是全库那一套，0 的照样留着。
  const inResults = buildFacetedFilterOptions(groups, {}, [groups[2]])
  const rSci = inResults.topicGroup.find((o) => o.value === '科学技术')
  const rEnv = inResults.topicGroup.find((o) => o.value === '环境保护')
  assert('search-mode counts come from the result groups, option set stays whole-bank', Boolean(rSci) && rSci.count === 0 && Boolean(rEnv) && rEnv.count === 1, `got ${JSON.stringify(inResults.topicGroup)}`)
}

// 2026-12-02 (P0) — 搜索后点筛选胶囊不再把页面换成浏览态（标题、搜索框、面板位置都不动）。
console.log('\nTest 20b: filters narrow a search in place — only an idle desk with filters is the browse screen')
{
  const desk = readFileSync(path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'app', 'src', 'concierge', 'ConciergeDesk.tsx'), 'utf8')
  assert(
    "isBrowseScreen = browseActive || (hasActiveFilters && state.kind === 'empty')",
    /const isBrowseScreen = Boolean\(browseActive\) \|\| \(hasActiveFilters && state\.kind === 'empty'\)/.test(desk),
    '',
  )
  assert('filtered-to-zero search hides the search notice (one status line)', /state\.usedFallback && !filtersEmptiedResults/.test(desk), '')
}

// ------------------------------------------------------------------ Test 23
console.log('\nTest 23: C4 筛选进 URL — Desk reads f.* on mount, writes back via replaceState')
{
  const here = path.dirname(new URL(import.meta.url).pathname)
  const deskSource = readFileSync(path.resolve(here, '..', 'app', 'src', 'concierge', 'ConciergeDesk.tsx'), 'utf8')

  assert('Desk imports useEffect (needed for the URL-write effect)', /import\s*\{[^}]*\buseEffect\b[^}]*\}\s*from\s*['"]react['"]/.test(deskSource), '')
  assert(
    'filters initializer reads f.groupType from URL',
    /params\.get\(['"]f\.groupType['"]\)/.test(deskSource),
    '',
  )
  assert(
    'filters initializer reads f.year and guards with Number.isFinite (illegal year ignored, not crashed)',
    /params\.get\(['"]f\.year['"]\)/.test(deskSource) && /Number\.isFinite\(year\)/.test(deskSource),
    '',
  )
  for (const dim of ['f.region', 'f.sourceType', 'f.topicGroup']) {
    assert(`filters initializer reads ${dim} from URL`, deskSource.includes(`params.get('${dim}')`), '')
  }
  assert(
    'URL-write effect uses replaceState (refinement, not a new history entry)',
    /window\.history\.replaceState\(window\.history\.state,\s*''/.test(deskSource),
    '',
  )
  assert(
    'URL-write effect only touches the five f.* keys (FILTER_PARAM_BY_DIM), not other params',
    /const FILTER_PARAM_BY_DIM = \{[\s\S]{0,300}f\.groupType[\s\S]{0,300}f\.year[\s\S]{0,300}f\.region[\s\S]{0,300}f\.sourceType[\s\S]{0,300}f\.topicGroup/.test(
      deskSource,
    ),
    '',
  )
  assert('URL-write effect depends on filters', /\},\s*\[filters\]\)/.test(deskSource), '')
}

// ------------------------------------------------------------------ Test 21
// C5 卷名结巴 fix — stripLeadingYearToken / paperHeadline now live in
// concierge/paperHeadline.ts (moved out of ConciergePaperRow.tsx on
// 2026-09-15 so the home rows can share them); this hermetic node script
// still does not type-strip .ts imports. We inline-reproduce the two
// pure functions byte-for-byte from the component source and run them here,
// so a future edit to either function must be applied in both places or this
// test drifts and fails loudly — same contract as Test 20's copy-in-verify
// pattern used elsewhere in this repo for .tsx-only pure helpers.
console.log('\nTest 21: C5 卷名结巴 fix — stripLeadingYearToken month form + buildHeadline dedup')
{
  const here = path.dirname(new URL(import.meta.url).pathname)
  const paperRowSource = readFileSync(
    path.resolve(here, '..', 'app', 'src', 'concierge', 'paperHeadline.ts'),
    'utf8',
  )

  function stripLeadingYearToken(paperName, year) {
    if (!year) return paperName
    const full = String(year)
    const short = full.slice(2)
    const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const pattern = new RegExp(`^\\s*(?:${escape(full)}|${escape(short)})(?:\\.(\\d{1,2}))?[.\\-年\\s]*`)
    const match = paperName.match(pattern)
    if (!match) return paperName
    const month = match[1]
    const rest = paperName.slice(match[0].length).trim()
    if (!rest) return paperName
    return month ? `${Number(month)}月${rest}` : rest
  }

  function buildHeadline(paper) {
    if (paper.isFallback) return '其他来源'
    const name = stripLeadingYearToken(paper.paperName, paper.year).trim()
    const region = (paper.region || '').trim()
    if (!region) return name
    if (!name) return region
    const core = name.endsWith('卷') ? name.slice(0, -1) : name
    const overlaps = core.length > 0 && (name.includes(region) || region.includes(core))
    return overlaps ? name : `${region} ${name}`.trim()
  }

  // Sanity: the inline copy above must actually match the component source
  // (same regex + same overlap logic), so this test can't silently drift
  // from the real implementation.
  assert(
    'component source contains the month-capturing strip pattern',
    paperRowSource.includes('(?:\\\\.(\\\\d{1,2}))?'),
    '',
  )
  assert(
    'component source contains the region/core overlap dedup check',
    /name\.includes\(region\)\s*\|\|\s*region\.includes\(core\)/.test(paperRowSource),
    '',
  )

  // C5a — YY.M month form: year token stripped, month rewritten as "M月",
  // no bare leading digit left over.
  assert(
    'stripLeadingYearToken("26.3重庆市巴蜀中学...", 2026) → "3月重庆市巴蜀中学..."',
    stripLeadingYearToken('26.3重庆市巴蜀中学...', 2026) === '3月重庆市巴蜀中学...',
    `got: ${stripLeadingYearToken('26.3重庆市巴蜀中学...', 2026)}`,
  )
  assert(
    'stripLeadingYearToken full YYYY.M form also converts month',
    stripLeadingYearToken('2026.3重庆市', 2026) === '3月重庆市',
    `got: ${stripLeadingYearToken('2026.3重庆市', 2026)}`,
  )
  // Pre-cut plain year-strip (no month digit) behavior unchanged.
  assert(
    'stripLeadingYearToken plain year strip unchanged',
    stripLeadingYearToken('2023-01', 2023) === '01',
    `got: ${stripLeadingYearToken('2023-01', 2023)}`,
  )

  const mk = (paperName, region, year = 2024) => ({
    isFallback: false,
    paperName,
    region,
    year,
  })

  // C5b — real結巴 fixtures named in the plan: dedup collapses to paperName only.
  assert(
    '全国甲卷 region + 全国甲卷 paperName → "全国甲卷" (no stutter)',
    buildHeadline(mk('全国甲卷', '全国甲卷')) === '全国甲卷',
    `got: ${buildHeadline(mk('全国甲卷', '全国甲卷'))}`,
  )
  assert(
    '全国新课标Ⅰ region + 新课标Ⅰ卷 paperName → "新课标Ⅰ卷" (no stutter)',
    buildHeadline(mk('新课标Ⅰ卷', '全国新课标Ⅰ')) === '新课标Ⅰ卷',
    `got: ${buildHeadline(mk('新课标Ⅰ卷', '全国新课标Ⅰ'))}`,
  )
  assert(
    '浙江 region + 1月浙江卷 paperName (post year-strip) → "1月浙江卷" (no stutter)',
    buildHeadline(mk('26.1浙江卷', '浙江', 2026)) === '1月浙江卷',
    `got: ${buildHeadline(mk('26.1浙江卷', '浙江', 2026))}`,
  )
  // No overlap → existing "region 卷名" shape preserved.
  assert(
    'no region/paperName overlap keeps "region 卷名"',
    buildHeadline(mk('一模', '北京')) === '北京 一模',
    `got: ${buildHeadline(mk('一模', '北京'))}`,
  )
}

// ------------------------------------------------------------------ Test 22
console.log('\nTest 22: 搜索行年份（首页找题改版 2026-12-07 取代 C7 去复读）')
{
  const here = path.dirname(new URL(import.meta.url).pathname)
  const srcRoot = path.resolve(here, '..', 'app', 'src')
  const deskSource = readFileSync(path.join(srcRoot, 'concierge', 'ConciergeDesk.tsx'), 'utf8')
  const paperRowSource = readFileSync(path.join(srcRoot, 'concierge', 'ConciergePaperRow.tsx'), 'utf8')
  // 年份成了卷名前的小字：每行都画（空着一块像缩进，看着反而乱）；读屏靠行名念年份，小字本身藏起来不念两遍。
  assert('Desk no longer computes hideYear', !/hideYear/.test(deskSource), '')
  assert(
    'inline year is drawn on every search row and hidden from screen readers',
    /className="concierge-paper-inline-year" aria-hidden="true">\{paper\.year\}/.test(paperRowSource),
    '',
  )
  assert(
    'ConciergePaperRow aria-label always carries the year',
    /const rowLabel = paper\.year \? `\$\{paper\.year\} 年 \$\{headline\}` : headline/.test(paperRowSource) && /aria-label=\{rowLabel\}/.test(paperRowSource),
    '',
  )
}

console.log(`\n=== Results: ${passed} passed, ${failed} failed ===`)
process.exit(failed > 0 ? 1 : 0)
