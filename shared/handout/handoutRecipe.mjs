// 讲义台（BUB-531 / BUB-535）的配方：一份讲义唯一的保存形式。
// 编辑器、保存的文档（workshop_documents，tool = 'handout'）和服务端 PDF 都读它；
// 排版（shared/handout/handoutPaginate.mjs）把它按块量高度摆到 A4 页上。
//
// 一份讲义 = 块列表 + 浮动层（文本框）+ 主题 + 页面设置。块里的字是一串「字段」
// （inline runs）：{ t: 文字, m?: 记号, n?: 加注的字 }，记号只许下面列的几种。块不存位置，位置每次现排。
// 构件（知识框、例题卡……）里的字按「栏」存：一栏是几段，一段是一串字段。
//
// 外观只存档位（样式、颜色、宽度、间距），不存数值：数值在 handoutStyles.mjs 里，换主题、出 PDF 都跟着变。
//
// 配方带版本号；读旧版要能升到新版（和字帖配方同一规矩）。

export const HANDOUT_TOOL = 'handout'
export const HANDOUT_SCHEMA_VERSION = 1

// 块的种类。heading / text 是文字块（长了按行拆到下一页）；其余是构件，整块不跨页。
export const HANDOUT_TEXT_BLOCKS = Object.freeze(['heading', 'text'])
export const HANDOUT_BLOCK_TYPES = Object.freeze(['heading', 'text', 'box', 'example', 'table', 'writing', 'res'])
// 站内资源块（第 3 步）：存原题引用 + 文本快照。快照不在纸上改（原题更新后整块「换成新版」），按行跨页。
// kind：group 题组（语篇加题）、blank 单句语法填空（一块几道）、words 本篇生词；answers 只给自动生成的答案页用，不进配方。
export const HANDOUT_RES_KINDS = Object.freeze(['group', 'blank', 'words'])
// 快照里每段的角色：p 语篇段落、q 题干、o 选项、w 生词一条、h 小标题（答案页的块名）、a 答案一行。
export const HANDOUT_RES_ROLES = Object.freeze(['p', 'q', 'o', 'w', 'h', 'a'])
// 盒子类构件的三种：知识框、易错提醒、色块面板。
export const HANDOUT_BOX_VARIANTS = Object.freeze(['kbox', 'caution', 'panel'])

// 字上的记号：加粗、下划线、着重号、高亮、挖空、加注（加注带一句小字 n）。
export const HANDOUT_MARKS = Object.freeze(['b', 'u', 'dot', 'hl', 'blank', 'note'])
export const HANDOUT_THEMES = Object.freeze(['mist', 'mono', 'large'])
/**
 * 页面设置（第 4 步）：页码、班级姓名行、页眉（讲义名）、页脚（一行自己写的字）、文末答案页、
 * 学生版 / 老师版（学生版不印解析、只印在老师版的块和答案页）、标题字（宋体 / 黑体，黑体只在演示站有字体文件）。
 */
export const HANDOUT_PAGE_DEFAULTS = Object.freeze({ folio: true, nameLine: true, header: false, footer: false, footerText: '', answers: true, edition: 'teacher', headFont: 'serif' })

// 档位。每种构件能选哪些样式见 HANDOUT_STYLE_LEVELS；颜色、宽度、间距各构件共用。
/**
 * 讲评讲义的内容清单（第二批 A）：成稿时给块打上所属项 part，清单开关只管显隐（关是收起，不是删）。
 * 老师自己加的块没有 part，不受开关影响。默认关的两项（同考点补练、全文翻译）第一次打开时才生成。
 */
export const HANDOUT_PARTS = Object.freeze([
  { key: 'original', label: '原题', on: true },
  { key: 'answers', label: '答案', on: true },
  { key: 'analysis', label: '解析', on: true, teacher: true },
  { key: 'guide', label: '篇章导读', on: true },
  { key: 'sentences', label: '长难句', on: true },
  { key: 'words', label: '本篇生词', on: true },
  { key: 'listening', label: '听力原文', on: true, teacher: true },
  { key: 'writing', label: '写作范文', on: true },
  { key: 'drill', label: '同考点补练', on: false },
  { key: 'translation', label: '全文翻译', on: false, teacher: true },
])
const PART_KEYS = new Set(HANDOUT_PARTS.map(part => part.key))

/**
 * 这一块现在排不排（屏幕、分页、导出同一判断）：
 * 学生版不排「只印在老师版」的块；清单里关掉的项不排；
 * 「答案」行：汇到文末时不排（答案在答案页），老师版开着解析时也不排（解析每题第一行就是答案）。
 */
export function handoutBlockShown(block, page) {
  const student = page?.edition === 'student'
  if (block?.teacher && student) return false
  const contents = page?.contents
  const part = block?.part
  if (!contents || !part) return true
  if (contents.off.includes(part)) return false
  if (part === 'answers') {
    if (contents.answersAt === 'end') return false
    // 有解析框的题，老师版答案在解析框里，答案行收起；solo 的答案行后面没有解析框（卷子没这类解析），两版都印。
    if (!student && !block.solo && contents.has.includes('analysis') && !contents.off.includes('analysis')) return false
  }
  return true
}

/** 文末答案页排不排：讲评讲义看清单的「答案」那一行（汇到文末，两版都排）；其余讲义照旧（页面设置开着、只在老师版）。 */
export function handoutAnswerPageOn(page) {
  const contents = page?.contents
  if (contents) return contents.answersAt === 'end' && !contents.off.includes('answers')
  return page?.answers !== false && page?.edition !== 'student'
}

function validateContents(raw, path, errors) {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'object' || Array.isArray(raw)) { fail(errors, path, '内容清单格式不对'); return null }
  const keys = value => (Array.isArray(value) ? [...new Set(value.filter(key => PART_KEYS.has(key)))] : [])
  const contents = {
    has: keys(raw.has),
    off: keys(raw.off),
    answersAt: raw.answersAt === 'end' ? 'end' : 'inline',
  }
  if (typeof raw.paperId === 'string' && /^[A-Za-z0-9._:-]{1,160}$/.test(raw.paperId)) contents.paperId = raw.paperId
  // 默认关、还没生成过的项（第一次打开时生成）。
  const pending = keys(raw.pending)
  if (pending.length) contents.pending = pending
  return contents
}

export const HANDOUT_COLOR_LEVELS = Object.freeze([
  { key: 'mint', label: '薄荷' }, { key: 'amber', label: '琥珀' }, { key: 'coral', label: '珊瑚' },
  { key: 'slate', label: '石青' }, { key: 'gray', label: '灰' },
])
export const HANDOUT_WIDTH_LEVELS = Object.freeze([{ key: 'full', label: '通栏' }, { key: 'half', label: '半宽' }])
export const HANDOUT_SPACE_LEVELS = Object.freeze([{ key: 'tight', label: '紧' }, { key: 'normal', label: '标准' }, { key: 'loose', label: '松' }])
export const HANDOUT_LIST_LEVELS = Object.freeze([{ key: 'none', label: '段落' }, { key: 'bullet', label: '圆点' }, { key: 'number', label: '编号' }])
export const HANDOUT_WRITING_LINES = Object.freeze([3, 5, 8, 12])
export const HANDOUT_STYLE_LEVELS = Object.freeze({
  kbox: [{ key: 'soft', label: '浅底' }, { key: 'line', label: '描边' }, { key: 'tab', label: '标签' }],
  caution: [{ key: 'bar', label: '竖条' }, { key: 'soft', label: '浅底' }],
  panel: [{ key: 'soft', label: '浅底' }, { key: 'solid', label: '深底' }],
  example: [{ key: 'card', label: '卡片' }, { key: 'plain', label: '简洁' }],
  table: [{ key: 'lines', label: '横线' }, { key: 'grid', label: '全框' }],
  writing: [{ key: 'lines', label: '横线' }, { key: 'grid', label: '方格' }],
})
// 哪些构件能选颜色、能半宽。
export const HANDOUT_COLORABLE = Object.freeze(['kbox', 'panel', 'table'])
export const HANDOUT_HALFABLE = Object.freeze(['kbox', 'caution', 'panel', 'example', 'table'])

export const HANDOUT_LIMITS = Object.freeze({
  title: 80,
  blocks: 600,
  blockText: 4000,
  // 站内资源块装的是整篇语篇加题，单块和整份的字数上限放宽。
  resText: 12000,
  resParas: 240,
  resAnswers: 80,
  totalText: 80000,
  footerText: 40,
  runs: 400,
  // 讲评初稿给满后一组的解析框能有 15 题 × 4 段。
  paragraphs: 120,
  tableRows: 20,
  tableCols: 6,
  floats: 40,
  note: 40,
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

/** 一块里所有的字（数字数、补字体、结构栏的名字都用它）。 */
export function handoutBlockText(block) {
  if (block.type === 'heading' || block.type === 'text') return runsText(block.text)
  if (block.type === 'res') return [runsText(block.snap?.title), runsText(block.snap?.source), ...(block.snap?.body || []).map(para => runsText(para.t))].join('\n')
  return handoutBlockFields(block).map(([, paras]) => paras.map(runsText).join('\n')).join('\n')
}

/** 构件的栏：[[栏名, 段落[]]]，按画出来的顺序。文字块没有栏。 */
export function handoutBlockFields(block) {
  if (block.type === 'box') return [['title', [block.title]], ['body', block.body]]
  if (block.type === 'example') return [['label', [block.label]], ['source', [block.source]], ['stem', block.stem], ['analysis', block.analysis]]
  if (block.type === 'table') return block.rows.flatMap((row, r) => row.map((cell, c) => [`c${r}-${c}`, cell]))
  return []
}

/** 相邻同记号的字段并成一段；空字段丢掉。 */
export function normalizeRuns(runs) {
  const out = []
  for (const run of runs || []) {
    if (!run || typeof run.t !== 'string' || !run.t) continue
    let marks = [...new Set((run.m || []).filter(mark => HANDOUT_MARKS.includes(mark)))].sort()
    const note = marks.includes('note') && typeof run.n === 'string' && run.n.trim() ? run.n.trim().slice(0, HANDOUT_LIMITS.note) : ''
    if (!note) marks = marks.filter(mark => mark !== 'note')
    const last = out[out.length - 1]
    if (last && sameMarks(last.m || [], marks) && (last.n || '') === note) last.t += run.t
    else out.push({ t: run.t, ...(marks.length ? { m: marks } : {}), ...(note ? { n: note } : {}) })
  }
  return out
}

function sameMarks(a, b) {
  return a.length === b.length && a.every((mark, index) => mark === b[index])
}

/**
 * 单句语法填空一道题做成例题卡的内容（题面、解析、出处、ref）。全是普通文字，老师随便改。
 * 题面：句子带提示词，空处一段下划线；解析同讲评：第一行加粗「答案：…」后跟考点，下一段理由。不印陷阱名。
 */
export function handoutExampleFromBlank({ itemId, stem, facetKey, answers = [], reason = '', facetLabel = '', sourceLine = '' }) {
  const hint = stem.hint ? ` (${stem.hint})` : ''
  const answer = answers.filter(Boolean).join(' / ') || '—'
  const analysis = [[{ t: `答案：${answer}`, m: ['b'] }, ...(facetLabel ? [{ t: `\u3000${facetLabel}` }] : [])]]
  if (reason) analysis.push(textRuns(reason))
  return {
    stem: [normalizeRuns([{ t: (stem.before || '').trimStart() }, { t: '\u2002'.repeat(8), m: ['u'] }, { t: `${hint}${stem.after || ''}`.replace(/\s+$/, '') }])],
    analysis,
    source: textRuns(sourceLine),
    ref: { kind: 'blank', ids: [itemId], ...(facetKey ? { facets: [facetKey] } : {}) },
  }
}

/**
 * 「换」的轮转：order 是候选的固定顺序（id 列表，已去掉不能出的），current 是现在用着的。
 * 从现在这几道里最靠后那道的下一道起往后取 count 道（到尾回头），跳过现在用着的；
 * 连换 N 次能把 N 道候选都走一遍再回头。没有别的可换返回 []。
 */
export function handoutRotatePick(order, current, count = 1) {
  const now = new Set(current)
  let last = -1
  order.forEach((id, index) => { if (now.has(id)) last = index })
  const picked = []
  for (let step = 1; step <= order.length && picked.length < count; step += 1) {
    const id = order[(last + step + order.length) % order.length]
    if (!now.has(id) && !picked.includes(id)) picked.push(id)
  }
  return picked
}

export function textRuns(text) {
  return text ? [{ t: text }] : []
}

const paras = (...texts) => texts.map(textRuns)

function look(type, fields, defaults) {
  const out = {}
  for (const key of ['style', 'color', 'width', 'space']) {
    const value = fields[key] ?? defaults[key]
    if (value !== undefined) out[key] = value
  }
  return out
}

/** 新建一块。fields 里给什么用什么，其余用起手的样子（插入菜单用）。 */
export function createHandoutBlock(type, fields = {}) {
  const id = newHandoutBlockId()
  const pageBreak = fields.pageBreak ? { pageBreak: true } : {}
  if (type === 'heading') return { id, type, level: fields.level === 1 ? 1 : 2, text: normalizeRuns(fields.text || []), ...pageBreak }
  if (type === 'box') {
    const variant = HANDOUT_BOX_VARIANTS.includes(fields.variant) ? fields.variant : 'kbox'
    // 示范字不进配方（规划验收 2026-12-18：忘了改会印出去）；编辑器里用灰色占位字提示。易错提醒的「易错」是真标题。
    const title = variant === 'caution' ? textRuns('易错') : []
    return {
      id, type, variant,
      title: fields.title ?? title,
      body: fields.body ?? [[]],
      ...look(type, fields, { style: HANDOUT_STYLE_LEVELS[variant][0].key, ...(HANDOUT_COLORABLE.includes(variant) ? { color: 'mint' } : {}), width: 'full', space: 'normal' }),
      ...pageBreak,
    }
  }
  if (type === 'example') {
    return {
      id, type,
      label: fields.label ?? textRuns('例 1'),
      source: fields.source ?? [],
      stem: fields.stem ?? [[]],
      analysis: fields.analysis ?? [[]],
      ...look(type, fields, { style: 'card', width: 'full', space: 'normal' }),
      ...pageBreak,
    }
  }
  if (type === 'table') {
    const rows = fields.rows ?? [
      [[[]], [[]], [[]]],
      [[[]], [[]], [[]]],
      [[[]], [[]], [[]]],
    ]
    return { id, type, rows, ...look(type, fields, { style: 'lines', color: 'mint', width: 'full', space: 'normal' }), ...pageBreak }
  }
  if (type === 'writing') {
    return { id, type, lines: HANDOUT_WRITING_LINES.includes(fields.lines) ? fields.lines : 5, ...look(type, fields, { style: 'lines', space: 'normal' }), ...pageBreak }
  }
  const list = fields.list === 'bullet' || fields.list === 'number' ? { list: fields.list } : {}
  return { id, type: 'text', text: normalizeRuns(fields.text || []), ...list, ...(fields.space && fields.space !== 'normal' ? { space: fields.space } : {}), ...pageBreak }
}

/** 浮动文本框：位置和宽度用毫米，相对纸的左上角。 */
export function createHandoutFloat(page, fields = {}) {
  return {
    id: newHandoutBlockId(),
    page: Math.max(0, page | 0),
    x: fields.x ?? 120,
    y: fields.y ?? 40,
    w: fields.w ?? 66,
    body: fields.body ?? [[]],
    style: fields.style === 'plain' ? 'plain' : 'note',
  }
}

/** 新建讲义的起手稿：一个大标题、一句导语、一个小标题、一段正文。 */
export function defaultHandoutRecipe(title = '未命名讲义') {
  return {
    schemaVersion: HANDOUT_SCHEMA_VERSION,
    tool: HANDOUT_TOOL,
    title,
    theme: 'mist',
    page: { ...HANDOUT_PAGE_DEFAULTS },
    blocks: [
      createHandoutBlock('heading', { level: 1, text: textRuns(title) }),
      createHandoutBlock('text', { text: [] }),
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
  if (raw.length > HANDOUT_LIMITS.runs) fail(errors, path, `一段最多 ${HANDOUT_LIMITS.runs} 段格式`)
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
    if (run.n !== undefined && typeof run.n !== 'string') {
      fail(errors, `${path}[${index}].n`, '加注要是字')
      return
    }
    // 换行只在段之间（回车分段），段里的字不带控制字符。
    runs.push({ t: run.t.replace(/[\u0000-\u0008\u000a-\u001f\u007f]/g, ' '), ...(run.m?.length ? { m: run.m } : {}), ...(run.n ? { n: run.n } : {}) })
  })
  return normalizeRuns(runs)
}

function validateParas(raw, path, errors) {
  if (!Array.isArray(raw) || !raw.length) {
    fail(errors, path, '至少要有一段')
    return [[]]
  }
  if (raw.length > HANDOUT_LIMITS.paragraphs) fail(errors, path, `一栏最多 ${HANDOUT_LIMITS.paragraphs} 段`)
  return raw.slice(0, HANDOUT_LIMITS.paragraphs).map((runs, index) => validateRuns(runs, `${path}[${index}]`, errors))
}

function pickLevel(raw, key, allowed, fallback, path, errors) {
  if (raw[key] === undefined) return fallback
  if (!allowed.includes(raw[key])) {
    fail(errors, `${path}.${key}`, '档位无效')
    return fallback
  }
  return raw[key]
}

const keysOf = levels => levels.map(level => level.key)

function validateLook(raw, styleKey, path, errors, { color = false, half = false } = {}) {
  const out = {}
  out.style = pickLevel(raw, 'style', keysOf(HANDOUT_STYLE_LEVELS[styleKey]), HANDOUT_STYLE_LEVELS[styleKey][0].key, path, errors)
  if (color) out.color = pickLevel(raw, 'color', keysOf(HANDOUT_COLOR_LEVELS), 'mint', path, errors)
  if (half) out.width = pickLevel(raw, 'width', keysOf(HANDOUT_WIDTH_LEVELS), 'full', path, errors)
  out.space = pickLevel(raw, 'space', keysOf(HANDOUT_SPACE_LEVELS), 'normal', path, errors)
  return out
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
  const pageBreak = raw.pageBreak === true ? { pageBreak: true } : {}
  let block
  if (raw.type === 'heading') {
    if (raw.level !== 1 && raw.level !== 2) fail(errors, `${path}.level`, '标题级别只能是 1 或 2')
    block = { id: raw.id, type: 'heading', level: raw.level === 1 ? 1 : 2, text: validateRuns(raw.text ?? [], `${path}.text`, errors), ...pageBreak }
  } else if (raw.type === 'text') {
    const list = pickLevel(raw, 'list', ['bullet', 'number'], undefined, path, errors)
    const space = pickLevel(raw, 'space', keysOf(HANDOUT_SPACE_LEVELS), 'normal', path, errors)
    block = { id: raw.id, type: 'text', text: validateRuns(raw.text ?? [], `${path}.text`, errors), ...(list ? { list } : {}), ...(space !== 'normal' ? { space } : {}), ...pageBreak }
  } else if (raw.type === 'box') {
    const variant = HANDOUT_BOX_VARIANTS.includes(raw.variant) ? raw.variant : 'kbox'
    if (raw.variant !== variant) fail(errors, `${path}.variant`, '盒子种类无效')
    block = {
      id: raw.id, type: 'box', variant,
      title: validateRuns(raw.title ?? [], `${path}.title`, errors),
      body: validateParas(raw.body, `${path}.body`, errors),
      ...validateLook(raw, variant, path, errors, { color: HANDOUT_COLORABLE.includes(variant), half: true }),
      ...pageBreak,
    }
  } else if (raw.type === 'example') {
    block = {
      id: raw.id, type: 'example',
      label: validateRuns(raw.label ?? [], `${path}.label`, errors),
      source: validateRuns(raw.source ?? [], `${path}.source`, errors),
      stem: validateParas(raw.stem, `${path}.stem`, errors),
      analysis: validateParas(raw.analysis, `${path}.analysis`, errors),
      ...validateLook(raw, 'example', path, errors, { half: true }),
      ...exampleRef(raw.ref, path, errors),
      ...pageBreak,
    }
  } else if (raw.type === 'table') {
    let rows = Array.isArray(raw.rows) ? raw.rows : []
    if (!rows.length || rows.length > HANDOUT_LIMITS.tableRows) fail(errors, `${path}.rows`, `表格要有 1 到 ${HANDOUT_LIMITS.tableRows} 行`)
    rows = rows.slice(0, HANDOUT_LIMITS.tableRows)
    const cols = Math.min(HANDOUT_LIMITS.tableCols, Math.max(1, ...rows.map(row => (Array.isArray(row) ? row.length : 0))))
    block = {
      id: raw.id, type: 'table',
      rows: (rows.length ? rows : [[]]).map((row, r) => Array.from({ length: cols }, (_, c) => {
        const cell = Array.isArray(row) ? row[c] : undefined
        return cell === undefined ? [[]] : validateParas(cell, `${path}.rows[${r}][${c}]`, errors)
      })),
      ...validateLook(raw, 'table', path, errors, { color: true, half: true }),
      ...pageBreak,
    }
  } else if (raw.type === 'res') {
    block = validateRes(raw, path, errors, pageBreak)
  } else {
    const lines = HANDOUT_WRITING_LINES.includes(raw.lines) ? raw.lines : 5
    if (raw.lines !== undefined && raw.lines !== lines) fail(errors, `${path}.lines`, '行数档位无效')
    block = { id: raw.id, type: 'writing', lines, ...validateLook(raw, 'writing', path, errors), ...pageBreak }
  }
  const limit = block.type === 'res' ? HANDOUT_LIMITS.resText : HANDOUT_LIMITS.blockText
  if ([...handoutBlockText(block)].length > limit) fail(errors, path, `一块最多 ${limit} 个字`)
  // 「只印在老师版」：学生版不排这一块（讲评的答案与解析、讲法提示）。
  if (raw.teacher === true) block.teacher = true
  if (PART_KEYS.has(raw.part)) block.part = raw.part
  if (raw.solo === true && block.part === 'answers') block.solo = true
  return block
}

const REF_ID = /^[A-Za-z0-9._:-]{1,160}$/

/**
 * 例题卡从题库选的题：没有就是老师自己写的卡。
 *   单句语法填空 { kind: 'blank', ids: [一道], facets: [考点] }
 *   题组里的小题 { kind: 'question', ids: [一道], paperId, groupId, groupType, facets: [考查类型], anchor: 第一次选的题组, origin: 第一次选的那道 }
 */
const EXAMPLE_GROUP_TYPES = ['reading', 'cloze']
function exampleRef(raw, path, errors) {
  if (raw === undefined) return {}
  const ok = id => typeof id === 'string' && REF_ID.test(id)
  const ids = raw && typeof raw === 'object' && Array.isArray(raw.ids) ? raw.ids.filter(ok).slice(0, 1) : []
  const question = raw?.kind === 'question'
  if (!raw || !['blank', 'question'].includes(raw.kind) || !ids.length
    || (question && (!ok(raw.paperId) || !ok(raw.groupId) || !EXAMPLE_GROUP_TYPES.includes(raw.groupType)))) {
    fail(errors, `${path}.ref`, '例题出处引用无效')
    return {}
  }
  const facets = Array.isArray(raw.facets) ? raw.facets.filter(ok).slice(0, 5) : []
  const extra = question ? { paperId: raw.paperId, groupId: raw.groupId, groupType: raw.groupType, ...(ok(raw.anchor) ? { anchor: raw.anchor } : {}), ...(ok(raw.origin) ? { origin: raw.origin } : {}) } : {}
  return { ref: { kind: raw.kind, ids, ...extra, ...(facets.length ? { facets } : {}) } }
}

function validateRes(raw, path, errors, pageBreak) {
  const kind = HANDOUT_RES_KINDS.includes(raw.kind) ? raw.kind : 'group'
  if (raw.kind !== kind) fail(errors, `${path}.kind`, '资源种类无效')
  const ref = raw.ref && typeof raw.ref === 'object' ? raw.ref : {}
  const ids = Array.isArray(ref.ids) ? ref.ids.filter(id => typeof id === 'string' && REF_ID.test(id)).slice(0, HANDOUT_LIMITS.resAnswers) : []
  if (!ids.length) fail(errors, `${path}.ref.ids`, '要有原题引用')
  const cleanRef = { ids }
  if (typeof ref.paperId === 'string' && REF_ID.test(ref.paperId)) cleanRef.paperId = ref.paperId
  if (Array.isArray(ref.facets)) cleanRef.facets = ref.facets.filter(id => typeof id === 'string' && REF_ID.test(id)).slice(0, 20)
  if (typeof ref.hash === 'string' && /^[a-z0-9]{1,24}$/.test(ref.hash)) cleanRef.hash = ref.hash
  else fail(errors, `${path}.ref.hash`, '快照指纹无效')
  if (typeof ref.at === 'string' && ref.at.length <= 40) cleanRef.at = ref.at
  const snap = raw.snap && typeof raw.snap === 'object' ? raw.snap : {}
  const body = Array.isArray(snap.body) ? snap.body : []
  if (body.length > HANDOUT_LIMITS.resParas) fail(errors, `${path}.snap.body`, `快照最多 ${HANDOUT_LIMITS.resParas} 段`)
  const answers = Array.isArray(snap.answers) ? snap.answers : []
  if (answers.length > HANDOUT_LIMITS.resAnswers) fail(errors, `${path}.snap.answers`, `答案最多 ${HANDOUT_LIMITS.resAnswers} 条`)
  return {
    id: raw.id, type: 'res', kind,
    // 生词块分一栏 / 两栏（默认两栏）；其余资源块没有这项。
    ...(kind === 'words' ? { cols: raw.cols === 1 ? 1 : 2 } : {}),
    ref: cleanRef,
    snap: {
      title: validateRuns(snap.title ?? [], `${path}.snap.title`, errors),
      source: validateRuns(snap.source ?? [], `${path}.snap.source`, errors),
      body: body.slice(0, HANDOUT_LIMITS.resParas).map((para, index) => ({
        k: HANDOUT_RES_ROLES.includes(para?.k) ? para.k : 'p',
        t: validateRuns(para?.t ?? [], `${path}.snap.body[${index}].t`, errors),
      })),
      answers: answers.slice(0, HANDOUT_LIMITS.resAnswers).map(item => ({
        q: String(item?.q ?? '').slice(0, 20),
        a: String(item?.a ?? '').slice(0, 300),
      })),
    },
    ...pageBreak,
  }
}

/**
 * 答案页：把讲义里站内资源块的答案按出现顺序汇成一块（不进配方，排在最后、从新一页开始）。
 * 屏幕和服务端 PDF 都用它。没有答案时返回 null。
 */
export function handoutAnswerBlock(recipe) {
  const body = []
  for (const block of recipe.blocks || []) {
    if (block.type !== 'res' || !block.snap?.answers?.length) continue
    if (recipe.page && !handoutBlockShown(block, recipe.page)) continue
    const name = runsText(block.snap.title) || '题目'
    body.push({ k: 'h', t: [{ t: name }] })
    const line = block.snap.answers.map(item => `${item.q}${item.q ? '\u00a0' : ''}${item.a}`) // 不换行空格：题号和答案不断开
    // 短答案（选择题字母、一两个词）一行放几个，长的各占一行。
    const short = line.every(text => [...text].length <= 16)
    if (short) {
      for (let i = 0; i < line.length; i += 5) body.push({ k: 'a', t: [{ t: line.slice(i, i + 5).join('\u3000\u3000') }] })
    } else line.forEach(text => body.push({ k: 'a', t: [{ t: text }] }))
  }
  if (!body.length) return null
  return { id: 'answers', type: 'res', kind: 'answers', ref: { ids: ['answers'], hash: '0' }, snap: { title: [{ t: '答案' }], source: [], body, answers: [] }, pageBreak: true }
}

function validateFloat(raw, path, errors, ids) {
  if (!raw || typeof raw !== 'object') {
    fail(errors, path, '文本框格式不对')
    return null
  }
  if (typeof raw.id !== 'string' || !ID_PATTERN.test(raw.id) || ids.has(raw.id)) {
    fail(errors, `${path}.id`, '文本框编号无效')
    return null
  }
  ids.add(raw.id)
  const num = (value, min, max, fallback) => (Number.isFinite(value) ? Math.round(Math.min(max, Math.max(min, value)) * 10) / 10 : fallback)
  return {
    id: raw.id,
    page: Number.isInteger(raw.page) && raw.page >= 0 && raw.page < 200 ? raw.page : 0,
    x: num(raw.x, 0, 190, 20),
    y: num(raw.y, 0, 280, 20),
    w: num(raw.w, 20, 170, 60),
    body: validateParas(raw.body, `${path}.body`, errors),
    style: raw.style === 'plain' ? 'plain' : 'note',
  }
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
  const rawPage = raw.page && typeof raw.page === 'object' ? raw.page : {}
  const footerText = typeof rawPage.footerText === 'string' ? rawPage.footerText.replace(/\s+/g, ' ').trim() : ''
  if ([...footerText].length > HANDOUT_LIMITS.footerText) fail(errors, 'page.footerText', `页脚最多 ${HANDOUT_LIMITS.footerText} 个字`)
  const page = {
    folio: rawPage.folio !== false,
    nameLine: rawPage.nameLine !== false,
    header: rawPage.header === true,
    footer: rawPage.footer === true,
    footerText: [...footerText].slice(0, HANDOUT_LIMITS.footerText).join(''),
    answers: rawPage.answers !== false,
    edition: rawPage.edition === 'student' ? 'student' : 'teacher',
    headFont: rawPage.headFont === 'sans' ? 'sans' : 'serif',
  }
  const contents = validateContents(rawPage.contents, 'page.contents', errors)
  if (contents) page.contents = contents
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
  const floats = []
  if (raw.floats !== undefined && !Array.isArray(raw.floats)) fail(errors, 'floats', '文本框列表要是数组')
  else if (Array.isArray(raw.floats)) {
    if (raw.floats.length > HANDOUT_LIMITS.floats) fail(errors, 'floats', `一份讲义最多 ${HANDOUT_LIMITS.floats} 个文本框`)
    raw.floats.slice(0, HANDOUT_LIMITS.floats).forEach((item, index) => {
      const checked = validateFloat(item, `floats[${index}]`, errors, ids)
      if (checked) floats.push(checked)
    })
  }
  const total = blocks.reduce((sum, block) => sum + [...handoutBlockText(block)].length, 0)
    + floats.reduce((sum, item) => sum + [...item.body.map(runsText).join('')].length, 0)
  if (total > HANDOUT_LIMITS.totalText) fail(errors, 'blocks', `一份讲义最多 ${HANDOUT_LIMITS.totalText} 个字`)
  const recipe = {
    schemaVersion: HANDOUT_SCHEMA_VERSION,
    tool: HANDOUT_TOOL,
    title: title || '未命名讲义',
    theme,
    page,
    blocks,
    floats,
  }
  return { ok: errors.length === 0, recipe, errors }
}

/** 快照指纹：快照 JSON 的 FNV-1a（两轮，各 32 位），36 进制。原题新拼出来的快照指纹不同，就提示「换成新版」。 */
export function handoutSnapHash(snap) {
  const text = JSON.stringify(snap)
  let a = 0x811c9dc5
  let b = 0x01000193 ^ text.length
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i)
    a = Math.imul(a ^ c, 0x01000193) >>> 0
    b = Math.imul(b ^ c ^ (i & 0xff), 0x01000193) >>> 0
  }
  return a.toString(36) + b.toString(36)
}
