// 课件配方 v1：校验、元素 id 规则、答案点击步骤。纯 ESM，Node 和浏览器都能用。类型见 recipe.d.mts。

export const DECK_CANVAS = Object.freeze({ width: 1000, height: 562.5, ratio: 0.5625 })
export const DECK_SCHEMA_VERSION = 1
// 一题四张选项图最多约 0.9 MB（source.mjs 的 FIGURE_SET_MAX_CHARS），留出两道这样的题和复制一页的余地。
export const DECK_LIMITS = Object.freeze({ maxBytes: 2560 * 1024, maxPages: 80 })
export const DECK_PAGE_KINDS = Object.freeze([
  'cover', 'structure', 'passage', 'question', 'paraphrase', 'distractor', 'sentence', 'vocab', 'grammar', 'qr', 'text', 'blank',
])

const GENERATED_ID = /^g:([a-z][a-z0-9-]*):([1-9][0-9]*)$/u
// 元素 id 只要求非空、≤ 64 字、同页唯一（Fable 验收 A，12-10 22:15 PT）：编辑器是 0.0.x，
// 万一哪条路径不走 host.createElementId，老师的课件也不能被判坏。g:<角色>:<序号> 只是生成元素的保留格式。
export const DECK_ELEMENT_ID_MAX = 64
const isElementId = id => typeof id === 'string' && id.length > 0 && id.length <= DECK_ELEMENT_ID_MAX

export function generatedElementId(role, index) {
  if (!/^[a-z][a-z0-9-]*$/u.test(role)) throw new TypeError(`元素角色不合规：${role}`)
  if (!Number.isInteger(index) || index < 1) throw new TypeError(`元素序号要从 1 起：${index}`)
  return `g:${role}:${index}`
}

function randomToken(length) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'
  const bytes = new Uint8Array(length)
  globalThis.crypto.getRandomValues(bytes)
  return Array.from(bytes, byte => alphabet[byte % alphabet.length]).join('')
}

export const userElementId = () => `u:${randomToken(12)}`
export const newDeckPageId = () => `p:${randomToken(12)}`
export const isGeneratedElementId = id => typeof id === 'string' && GENERATED_ID.test(id)

export function parseGeneratedElementId(id) {
  const match = typeof id === 'string' ? GENERATED_ID.exec(id) : null
  return match ? { role: match[1], index: Number(match[2]) } : null
}

/** 文字底下有标色块的文本框（原文、题干、选项）：画布和 PPT 里每行都要正好 lineHeight × 字号高，块才对得上字。 */
export const DECK_EXACT_LINE_ROLES = Object.freeze(['excerpt', 'stem', 'option'])

/** 只在自己那一步显示、下一下点击就收起的元素（讲解卡、指向原文出处的箭头、错项出处标色）。 */
export const isTransientRevealId = id => /^g:(arrow-[a-z]+|explain-[a-z]|hl-[a-z](-[a-z0-9]+)*):\d+$/u.test(id)

export function revealSteps(page) {
  const present = new Set((page?.slide?.elements ?? []).map(element => element.id))
  const byIndex = new Map()
  const extra = []
  for (const id of page?.answerElementIds ?? []) {
    if (!present.has(id)) continue
    const parsed = parseGeneratedElementId(id)
    if (!parsed) { extra.push([id]); continue }
    if (!byIndex.has(parsed.index)) byIndex.set(parsed.index, [])
    byIndex.get(parsed.index).push(id)
  }
  return [...[...byIndex.entries()].sort((a, b) => a[0] - b[0]).map(([, ids]) => ids), ...extra]
}

/** 放映放到第 step 步时要藏起来的元素：还没讲到的，和前面几步里讲完就收起的。导出的 PPT 按同一条规矩写退出动画。 */
export function hiddenAtStep(page, step) {
  const steps = revealSteps(page)
  return [...steps.slice(step).flat(), ...steps.slice(0, Math.max(0, step - 1)).flat().filter(isTransientRevealId)]
}

/** 逐项讲解的那几步：[{ label: 'A', step: 3 }]，step 是放映时点到第几下。四张讲解卡占同一个地方，改字时要一张张翻。 */
export function explainSteps(page) {
  return revealSteps(page).flatMap((ids, index) => ids.flatMap(id => {
    const label = /^explain-([a-z])$/u.exec(parseGeneratedElementId(id)?.role ?? '')?.[1]
    return label ? [{ label: label.toUpperCase(), step: index + 1 }] : []
  }))
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isFiniteNumber = value => typeof value === 'number' && Number.isFinite(value)

function byteLength(value) {
  return new TextEncoder().encode(JSON.stringify(value)).length
}

export function validateDeckRecipe(recipe) {
  const problems = []
  const add = (path, code, detail) => problems.push({ path, code, detail })
  if (!isObject(recipe)) {
    add('', 'bad-shape', '配方不是对象')
    return fail(problems)
  }
  if (recipe.schemaVersion !== DECK_SCHEMA_VERSION) add('schemaVersion', 'bad-shape', `schemaVersion 应为 ${DECK_SCHEMA_VERSION}`)
  if (recipe.tool !== 'deck') add('tool', 'bad-shape', "tool 应为 'deck'")
  if (typeof recipe.title !== 'string') add('title', 'bad-shape', 'title 应为字符串')
  const source = recipe.source
  if (!isObject(source) || source.kind !== 'question-group'
    || typeof source.paperId !== 'string' || typeof source.groupId !== 'string' || typeof source.fingerprint !== 'string') {
    add('source', 'bad-shape', 'source 应为 { kind: question-group, paperId, groupId, fingerprint }')
  }
  if (!Array.isArray(recipe.pages)) {
    add('pages', 'bad-shape', 'pages 应为数组')
    return fail(problems)
  }
  if (recipe.pages.length === 0) add('pages', 'no-pages', '至少要有一页')
  if (recipe.pages.length > DECK_LIMITS.maxPages) add('pages', 'too-many-pages', `${recipe.pages.length} 页，上限 ${DECK_LIMITS.maxPages}`)
  const pageIds = new Set()
  recipe.pages.forEach((page, pageIndex) => {
    const at = `pages[${pageIndex}]`
    if (!isObject(page)) { add(at, 'bad-shape', '页不是对象'); return }
    if (typeof page.id !== 'string' || !page.id) add(`${at}.id`, 'bad-shape', '页 id 应为非空字符串')
    else if (pageIds.has(page.id)) add(`${at}.id`, 'duplicate-page-id', `页 id 重复：${page.id}`)
    else pageIds.add(page.id)
    if (!DECK_PAGE_KINDS.includes(page.kind)) add(`${at}.kind`, 'bad-kind', `不认识的页类型：${page.kind}`)
    if (page.origin !== null) {
      const origin = page.origin
      if (!isObject(origin) || !isObject(origin.ref) || typeof origin.fingerprint !== 'string'
        || !DECK_PAGE_KINDS.includes(origin.ref.kind) || origin.ref.kind === 'text' || origin.ref.kind === 'blank') {
        add(`${at}.origin`, 'bad-shape', 'origin 应为 null 或 { ref: { kind, part?, questionId? }, fingerprint }')
      }
    }
    if (typeof page.notes !== 'string') add(`${at}.notes`, 'bad-shape', 'notes 应为字符串')
    const slide = page.slide
    if (!isObject(slide) || slide.viewportSize !== DECK_CANVAS.width || slide.viewportRatio !== DECK_CANVAS.ratio
      || !Array.isArray(slide.elements)) {
      add(`${at}.slide`, 'bad-shape', `slide 应为 1000 × 562.5 的 dsl Slide（viewportSize ${DECK_CANVAS.width}、viewportRatio ${DECK_CANVAS.ratio}）`)
      return
    }
    const elementIds = new Set()
    slide.elements.forEach((element, elementIndex) => {
      const where = `${at}.slide.elements[${elementIndex}]`
      if (!isObject(element) || typeof element.type !== 'string'
        || !isFiniteNumber(element.left) || !isFiniteNumber(element.top)
        || !isFiniteNumber(element.width) || (element.type !== 'line' && !isFiniteNumber(element.height))) {
        add(where, 'bad-shape', '元素要有 type、left、top、width、height')
        return
      }
      if (!isElementId(element.id)) {
        add(`${where}.id`, 'bad-element-id', `元素 id 应为 1–${DECK_ELEMENT_ID_MAX} 字的字符串`)
      }
      if (elementIds.has(element.id)) add(`${where}.id`, 'duplicate-element-id', `同页元素 id 重复：${element.id}`)
      elementIds.add(element.id)
    })
    if (!Array.isArray(page.answerElementIds) || page.answerElementIds.some(id => typeof id !== 'string')) {
      add(`${at}.answerElementIds`, 'bad-shape', 'answerElementIds 应为字符串数组')
    } else {
      // 老师可能删掉答案框：页上没有的答案 id 只是不再藏，不算坏配方；生成函数自己的检查在单测里断言。
      for (const id of page.answerElementIds) {
        if (!isElementId(id)) add(`${at}.answerElementIds`, 'bad-element-id', '答案元素 id 应为 1–64 字的字符串')
      }
    }
  })
  const bytes = byteLength(recipe)
  if (bytes > DECK_LIMITS.maxBytes) add('', 'too-large', `${bytes} 字节，上限 ${DECK_LIMITS.maxBytes}`)
  return problems.length ? fail(problems) : { ok: true, bytes }
}

function fail(problems) {
  const codes = new Set(problems.map(problem => problem.code))
  const message = codes.has('too-many-pages') ? `这份课件超过 ${DECK_LIMITS.maxPages} 页了，删掉几页再存。`
    : codes.has('too-large') ? '这份课件太大了，删掉几页或减少文字再存。'
      : codes.has('no-pages') ? '课件里还没有页。'
        : '这份课件的数据坏了，重新生成一份吧。'
  return { ok: false, problems, message }
}

/** 给编辑器、测试用：检查页上元素 id 是否都在 answerElementIds 的范围里（生成函数的自检）。 */
export function missingAnswerElements(page) {
  const present = new Set(page.slide.elements.map(element => element.id))
  return page.answerElementIds.filter(id => !present.has(id))
}
