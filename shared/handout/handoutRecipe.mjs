// 讲义台（BUB-531 / BUB-535）的配方：一份讲义唯一的保存形式。
// 编辑器、保存的文档（workshop_documents，tool = 'handout'）和服务端 PDF 都读它；
// 排版（shared/handout/handoutPaginate.mjs）把它按块量高度摆到 A4 页上。
//
// 一份讲义 = 块列表 + 浮动层（文本框，二步起）+ 主题 + 页面设置。块里的字是一串「字段」
// （inline runs）：{ t: 文字, m?: 记号 }，记号只许下面列的几种。块不存位置，位置每次现排。
//
// 配方带版本号；读旧版要能升到新版（和字帖配方同一规矩）。

export const HANDOUT_TOOL = 'handout'
export const HANDOUT_SCHEMA_VERSION = 1

// 块的种类。heading / text 是文字块（可以在纸上直接改）。其余是版式构件（二步起），整块不跨页。
export const HANDOUT_TEXT_BLOCKS = Object.freeze(['heading', 'text'])
export const HANDOUT_BLOCK_TYPES = Object.freeze([...HANDOUT_TEXT_BLOCKS])

// 字上的记号：加粗、下划线、着重号、高亮、挖空（二步起在选字小条里给）。
export const HANDOUT_MARKS = Object.freeze(['b', 'u', 'dot', 'hl', 'blank'])
export const HANDOUT_THEMES = Object.freeze(['mist', 'mono', 'large'])

export const HANDOUT_LIMITS = Object.freeze({
  title: 80,
  blocks: 600,
  blockText: 4000,
  totalText: 30000,
  runs: 400,
  idChars: 40,
})

const ID_PATTERN = /^[A-Za-z0-9_-]{1,40}$/

export function newHandoutBlockId() {
  const random = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '') : Math.random().toString(36).slice(2) + Date.now().toString(36)
  return `b${random.slice(0, 11)}`
}

export function runsText(runs) {
  return (runs || []).map(run => run.t).join('')
}

/** 相邻同记号的字段并成一段；空字段丢掉。 */
export function normalizeRuns(runs) {
  const out = []
  for (const run of runs || []) {
    if (!run || typeof run.t !== 'string' || !run.t) continue
    const marks = [...new Set((run.m || []).filter(mark => HANDOUT_MARKS.includes(mark)))].sort()
    const last = out[out.length - 1]
    if (last && sameMarks(last.m || [], marks)) last.t += run.t
    else out.push(marks.length ? { t: run.t, m: marks } : { t: run.t })
  }
  return out
}

function sameMarks(a, b) {
  return a.length === b.length && a.every((mark, index) => mark === b[index])
}

export function textRuns(text) {
  return text ? [{ t: text }] : []
}

export function createHandoutBlock(type, fields = {}) {
  if (type === 'heading') return { id: newHandoutBlockId(), type, level: fields.level === 1 ? 1 : 2, text: normalizeRuns(fields.text || []) }
  return { id: newHandoutBlockId(), type: 'text', text: normalizeRuns(fields.text || []), ...(fields.pageBreak ? { pageBreak: true } : {}) }
}

/** 新建讲义的起手稿：一个大标题、一句导语、一个小标题、一段正文。 */
export function defaultHandoutRecipe(title = '未命名讲义') {
  return {
    schemaVersion: HANDOUT_SCHEMA_VERSION,
    tool: HANDOUT_TOOL,
    title,
    theme: 'mist',
    page: { folio: true, nameLine: true },
    blocks: [
      createHandoutBlock('heading', { level: 1, text: textRuns(title) }),
      createHandoutBlock('text', { text: textRuns('在这里写这一讲要解决的一件事。') }),
      createHandoutBlock('heading', { level: 2, text: textRuns('一、') }),
      createHandoutBlock('text', { text: [] }),
    ],
    floats: [],
  }
}

function fail(errors, path, message) {
  errors.push({ path, message })
}

function validateRuns(raw, path, errors) {
  if (!Array.isArray(raw)) {
    fail(errors, path, '字段要是数组')
    return []
  }
  if (raw.length > HANDOUT_LIMITS.runs) fail(errors, path, `一块最多 ${HANDOUT_LIMITS.runs} 段格式`)
  const runs = []
  raw.forEach((run, index) => {
    if (!run || typeof run !== 'object' || typeof run.t !== 'string') {
      fail(errors, `${path}[${index}]`, '字段格式不对')
      return
    }
    if (run.m !== undefined && (!Array.isArray(run.m) || run.m.some(mark => !HANDOUT_MARKS.includes(mark)))) {
      fail(errors, `${path}[${index}].m`, '记号无效')
      return
    }
    // 换行只在块之间（回车分块），块里的字不带控制字符。
    runs.push({ t: run.t.replace(/[\u0000-\u0008\u000a-\u001f\u007f]/g, ' '), ...(run.m?.length ? { m: run.m } : {}) })
  })
  const normalized = normalizeRuns(runs)
  if ([...runsText(normalized)].length > HANDOUT_LIMITS.blockText) fail(errors, path, `一块最多 ${HANDOUT_LIMITS.blockText} 个字`)
  return normalized
}

function validateBlock(raw, path, errors, ids) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    fail(errors, path, '块格式不对')
    return null
  }
  if (typeof raw.id !== 'string' || !ID_PATTERN.test(raw.id)) fail(errors, `${path}.id`, '块编号无效')
  else if (ids.has(raw.id)) fail(errors, `${path}.id`, '块编号重复')
  else ids.add(raw.id)
  if (!HANDOUT_BLOCK_TYPES.includes(raw.type)) {
    fail(errors, `${path}.type`, '块类型无效')
    return null
  }
  const text = validateRuns(raw.text ?? [], `${path}.text`, errors)
  if (raw.type === 'heading') {
    if (raw.level !== 1 && raw.level !== 2) fail(errors, `${path}.level`, '标题级别只能是 1 或 2')
    return { id: raw.id, type: 'heading', level: raw.level === 1 ? 1 : 2, text, ...(raw.pageBreak === true ? { pageBreak: true } : {}) }
  }
  return { id: raw.id, type: 'text', text, ...(raw.pageBreak === true ? { pageBreak: true } : {}) }
}

/** 校验并规范一份配方。返回 { ok, recipe, errors }；ok 为 false 时 recipe 是尽量修好的样子，只供编辑器显示。 */
export function validateHandoutRecipe(raw) {
  const errors = []
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, recipe: null, errors: [{ path: '', message: '配方格式不对' }] }
  if (raw.schemaVersion !== HANDOUT_SCHEMA_VERSION) fail(errors, 'schemaVersion', '配方版本不认识')
  if (raw.tool !== HANDOUT_TOOL) fail(errors, 'tool', '不是讲义配方')
  const title = typeof raw.title === 'string' ? raw.title.replace(/\s+/g, ' ').trim() : ''
  if ([...title].length > HANDOUT_LIMITS.title) fail(errors, 'title', `名字最多 ${HANDOUT_LIMITS.title} 个字`)
  const theme = HANDOUT_THEMES.includes(raw.theme) ? raw.theme : 'mist'
  if (raw.theme !== undefined && raw.theme !== theme) fail(errors, 'theme', '主题无效')
  const page = {
    folio: raw.page?.folio !== false,
    nameLine: raw.page?.nameLine !== false,
  }
  const blocks = []
  const ids = new Set()
  if (!Array.isArray(raw.blocks)) fail(errors, 'blocks', '块列表要是数组')
  else {
    if (raw.blocks.length > HANDOUT_LIMITS.blocks) fail(errors, 'blocks', `一份讲义最多 ${HANDOUT_LIMITS.blocks} 块`)
    raw.blocks.slice(0, HANDOUT_LIMITS.blocks).forEach((block, index) => {
      const checked = validateBlock(block, `blocks[${index}]`, errors, ids)
      if (checked) blocks.push(checked)
    })
  }
  const total = blocks.reduce((sum, block) => sum + [...runsText(block.text)].length, 0)
  if (total > HANDOUT_LIMITS.totalText) fail(errors, 'blocks', `一份讲义最多 ${HANDOUT_LIMITS.totalText} 个字`)
  const recipe = {
    schemaVersion: HANDOUT_SCHEMA_VERSION,
    tool: HANDOUT_TOOL,
    title: title || '未命名讲义',
    theme,
    page,
    blocks,
    floats: [],
  }
  return { ok: errors.length === 0, recipe, errors }
}
