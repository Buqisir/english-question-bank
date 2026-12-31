// 听力推荐标签 v2（底座 B，2026-12-10）：按内容指纹绑定，不按卷子版本号。
//   questions: { <题目指纹>: { traps: { <选项文字指纹>: 陷阱 }, evidence: [{ heard, option }] } }
// 陷阱标在错项的文字上，换了选项顺序、卷子返修重发都对得上；题干或选项真改了的题，指纹变了，标签自然不用。
// 设问类型不存：服务器读卷时按题干现算（stemType.mjs）。
// evidence 是「录音里的证据词组 ↔ 正确选项里换了说法的词组」，错因③（听懂了没对上同义替换）用。
// 导题 Agent 产出（fast-import finish 写 fast/listening-rec-labels-v2.json，送审后 PUT 上传），服务器侧库存放。
import { optionFingerprint, questionFingerprint } from '../content-fingerprint/fingerprint.mjs'
import { TRAP_TYPES } from './taxonomy.mjs'

export const LISTENING_REC_LABELS_V2_SCHEMA = 'listening-rec-labels-v2'
export const LISTENING_REC_LABELS_V2_FILE = 'listening-rec-labels-v2.json'
export const REC_LABEL_VERSION = 'trap-v2+evidence-v1'

const PAPER_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/
const FINGERPRINT_PATTERN = /^[0-9a-f]{16}$/
export const REC_LABEL_LIMITS = Object.freeze({ questions: 400, trapsPerQuestion: 4, evidencePerQuestion: 3, phraseChars: 160 })

export class RecLabelsError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}

const phrase = value => typeof value === 'string' && value.trim().length > 0 && value.length <= REC_LABEL_LIMITS.phraseChars

/** 校验一份 v2 标签，返回只含已知字段的规范化副本。 */
export function validateRecLabelsV2(document, expectedPaperId = null) {
  const fail = message => { throw new RecLabelsError(`听力推荐标签无效：${message}`) }
  if (!document || typeof document !== 'object' || Array.isArray(document)) fail('不是 JSON 对象')
  if (document.schemaVersion !== LISTENING_REC_LABELS_V2_SCHEMA) fail(`schemaVersion 应为 ${LISTENING_REC_LABELS_V2_SCHEMA}`)
  const { paperId, labelVersion, fingerprintVersion } = document
  if (typeof paperId !== 'string' || !PAPER_ID_PATTERN.test(paperId)) fail('paperId 格式不对')
  if (expectedPaperId && paperId !== expectedPaperId) fail('paperId 与地址不一致')
  if (typeof labelVersion !== 'string' || !labelVersion || labelVersion.length > 64) fail('labelVersion 不对')
  if (fingerprintVersion !== 1) fail('fingerprintVersion 应为 1')
  const questions = document.questions
  if (!questions || typeof questions !== 'object' || Array.isArray(questions)) fail('questions 应为对象')
  const entries = Object.entries(questions)
  if (entries.length === 0 || entries.length > REC_LABEL_LIMITS.questions) fail('题数不对')
  const normalized = {}
  for (const [fingerprint, question] of entries) {
    if (!FINGERPRINT_PATTERN.test(fingerprint)) fail(`题目指纹 ${fingerprint} 格式不对`)
    if (!question || typeof question !== 'object' || Array.isArray(question)) fail(`${fingerprint} 应为对象`)
    const traps = question.traps ?? {}
    if (typeof traps !== 'object' || Array.isArray(traps) || Object.keys(traps).length > REC_LABEL_LIMITS.trapsPerQuestion) fail(`${fingerprint} traps 不对`)
    const cleanTraps = {}
    for (const [option, trap] of Object.entries(traps)) {
      if (!FINGERPRINT_PATTERN.test(option)) fail(`${fingerprint} 选项指纹 ${option} 格式不对`)
      if (!Object.hasOwn(TRAP_TYPES, trap)) fail(`${fingerprint} 陷阱 ${trap} 不认识`)
      cleanTraps[option] = trap
    }
    const evidence = question.evidence ?? []
    if (!Array.isArray(evidence) || evidence.length > REC_LABEL_LIMITS.evidencePerQuestion
      || evidence.some(pair => !phrase(pair?.heard) || !phrase(pair?.option))) fail(`${fingerprint} evidence 不对`)
    normalized[fingerprint] = { traps: cleanTraps, evidence: evidence.map(({ heard, option }) => ({ heard, option })) }
  }
  return { schemaVersion: LISTENING_REC_LABELS_V2_SCHEMA, paperId, labelVersion, fingerprintVersion: 1, questions: normalized }
}

const emptyLabel = label => !Object.keys(label.traps).length && !label.evidence.length

/**
 * 同一卷的两份 v2 标签按题合并，后一份覆盖前一份的同一题（卷子返修后旧题的标签留着无害，新题以新的为准）。
 * 新一份里陷阱和证据都空的题不覆盖已有的标签（worker 漏标不该清掉好标签）。
 */
export function mergeRecLabelsV2(previous, next) {
  const questions = { ...(previous?.questions ?? {}) }
  for (const [fingerprint, label] of Object.entries(next.questions)) {
    if (emptyLabel(label) && questions[fingerprint]) continue
    delete questions[fingerprint]
    questions[fingerprint] = label
  }
  const keys = Object.keys(questions)
  // 超过上限时丢最早的（对象键保持插入顺序，新标签排在后面）。
  const kept = keys.slice(Math.max(0, keys.length - REC_LABEL_LIMITS.questions))
  return { ...next, questions: Object.fromEntries(kept.map(key => [key, questions[key]])) }
}

const normalizedPhrase = text => String(text ?? '').normalize('NFKC').replace(/[‘’ʼ]/gu, "'").replace(/[“”]/gu, '"')
  .toLowerCase().replace(/\s+/gu, ' ').trim()

/** 词组在文本里（忽略大小写、空白和弯直引号差别）。 */
export function containsPhrase(text, part) {
  const needle = normalizedPhrase(part)
  return needle.length > 0 && normalizedPhrase(text).includes(needle)
}

/**
 * 导题时把讲评 worker 按题号写的陷阱和证据词组，换成按指纹绑定的 v2 标签。
 * @param {{paperId: string, questions: Array<{questionId: string, stem: string, options: Array<{label: string, text: string}>,
 *   answer: string, transcript: string, traps?: Record<string, string>, evidence?: Array<{heard: string, option: string}>}>}} input
 * @returns {{document: object|null, problems: string[]}} 不合格的陷阱或词组对逐条列进 problems 并跳过，其余照用；
 *   一题都没有时 document 是 null。
 */
export function buildRecLabelsV2({ paperId, questions }) {
  const problems = []
  const out = {}
  for (const question of questions) {
    const { questionId, stem, options, answer, transcript } = question
    const byLabel = new Map(options.map(option => [option.label, option.text]))
    const traps = {}
    for (const [label, trap] of Object.entries(question.traps ?? {})) {
      if (!byLabel.has(label)) { problems.push(`${questionId} 陷阱标在不存在的选项 ${label}`); continue }
      if (label === answer) { problems.push(`${questionId} 把正确答案 ${label} 标成了陷阱`); continue }
      if (!Object.hasOwn(TRAP_TYPES, trap)) { problems.push(`${questionId} 选项 ${label} 的陷阱 ${trap} 不在陷阱表里`); continue }
      const option = optionFingerprint(byLabel.get(label))
      if (!option) { problems.push(`${questionId} 选项 ${label} 没有文字，陷阱不标`); continue }
      traps[option] = trap
    }
    const missing = options.filter(option => option.label !== answer && !Object.hasOwn(question.traps ?? {}, option.label))
    if (missing.length) problems.push(`${questionId} 错项 ${missing.map(option => option.label).join('、')} 没标陷阱（不贴切就标 other）`)
    const evidence = []
    for (const pair of question.evidence ?? []) {
      if (!phrase(pair?.heard) || !phrase(pair?.option)) { problems.push(`${questionId} 证据词组为空或超过 ${REC_LABEL_LIMITS.phraseChars} 字符`); continue }
      if (!containsPhrase(transcript, pair.heard)) { problems.push(`${questionId} 证据词组「${pair.heard}」不在这段原文里`); continue }
      if (!containsPhrase(byLabel.get(answer), pair.option)) { problems.push(`${questionId} 「${pair.option}」不在正确选项 ${answer} 的文字里`); continue }
      evidence.push({ heard: pair.heard.trim(), option: pair.option.trim() })
    }
    if (evidence.length > REC_LABEL_LIMITS.evidencePerQuestion) {
      problems.push(`${questionId} 证据词组最多 ${REC_LABEL_LIMITS.evidencePerQuestion} 对，多的不用`)
      evidence.length = REC_LABEL_LIMITS.evidencePerQuestion
    }
    // 什么都没标的题不写：上传按题合并，空条目会盖掉这题已有的标签。
    if (!Object.keys(traps).length && !evidence.length) continue
    let fingerprint
    try {
      fingerprint = questionFingerprint({ family: 'listening', stem, options: options.map(option => option.text) })
    } catch (error) {
      problems.push(`${questionId} 算不出内容指纹（${error.message}），这题不标`)
      continue
    }
    out[fingerprint] = { traps, evidence }
  }
  if (!Object.keys(out).length) return { document: null, problems: [...problems, '没有可用的标签'] }
  return {
    document: validateRecLabelsV2({ schemaVersion: LISTENING_REC_LABELS_V2_SCHEMA, paperId, labelVersion: REC_LABEL_VERSION, fingerprintVersion: 1, questions: out }),
    problems,
  }
}
