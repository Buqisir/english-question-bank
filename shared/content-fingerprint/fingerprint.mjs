// 题目、选项和句子的内容指纹（听力题本规划「底座 B」，2026-12-10）。
// 学习数据和离线标签按内容绑定，不按卷子版本号绑定：卷子返修重发后，题干、选项、原文句子没变的，
// 指纹不变，标签、作答、标错记录照样对得上；真改了内容的题才算新题。
// 全站题型都用这一个模块（题本条目、标错记录、作答日志、听力推荐标签、连读标注）。规则按题型分派，
// 这一版实现选择题一类（听力、阅读、七选五、完形）；填空和改错留了扩展点，规则定了再加。
// 纯函数，Node 和浏览器都能用（哈希用 shared/paper-canonical/stable.mjs 的同步 sha256）。
import { sha256 } from '../paper-canonical/stable.mjs'

const sha256Hex = text => sha256(text).slice('sha256:'.length)

export const CONTENT_FINGERPRINT_VERSION = 1

const CHOICE = 'choice'
// 题型 → 规则。值为 null 的题型还没有规则，调用会抛 ContentFingerprintUnsupportedError。
export const FINGERPRINT_RULE_BY_FAMILY = Object.freeze({
  listening: CHOICE,
  reading: CHOICE,
  cloze: CHOICE,
  'seven-choices': CHOICE,
  'grammar-fill': null,
  'error-correction': null,
  'application-writing': null,
  'continuation-writing': null,
})

export class ContentFingerprintUnsupportedError extends Error {
  constructor(family) {
    super(`题型 ${family} 还没有内容指纹规则`)
    this.code = 'CONTENT_FINGERPRINT_UNSUPPORTED'
    this.family = family
  }
}

const SPEAKER_LABEL = /(^|\n)[ \t]*(?:M|W|Man|Woman|Q|A|Boy|Girl)[ \t]*[:：][ \t]*/gu
const BRACKET_NOTE = /【[^】]*】/gu
const QUOTES = [[/[‘’ʼ′`´]/gu, "'"], [/[“”″]/gu, '"'], [/[‐‑‒–—―]/gu, '-'], [/…/gu, '...']]

/**
 * 比对用的规范化文本：NFKC、引号破折号统一、去【…】注记（如「【此处可播放相关音频】」）、
 * 小写、空白合一、标点前不留空格。只改写法，不改用词：拼写改了就是内容改了。
 */
export function normalizeContentText(text) {
  let value = String(text ?? '').normalize('NFKC').replace(BRACKET_NOTE, ' ')
  for (const [pattern, replacement] of QUOTES) value = value.replace(pattern, replacement)
  return value.toLowerCase().replace(/\s+/gu, ' ').replace(/ ([,.;:!?)\]}'"])/gu, '$1').replace(/([(\[{]) /gu, '$1').trim()
}

function stemText(text) {
  // 题号（「21.」「5、」）是版面，不是内容。
  return normalizeContentText(text).replace(/^\d{1,3}\s*[.、)]\s*/u, '')
}

function optionText(text) {
  // 选项字母是版面，不是内容；陷阱等按选项文字绑定，换了顺序也对得上。
  return normalizeContentText(text).replace(/^[a-g]\s*[.、)]\s+/u, '')
}

const fingerprint = text => sha256Hex(text).slice(0, 16)

/** 一段文字（如一个选项）的指纹：16 位十六进制；规范化后为空时是 null。 */
export function optionFingerprint(text) {
  const normalized = optionText(text)
  return normalized ? fingerprint(`option-v${CONTENT_FINGERPRINT_VERSION}\n${normalized}`) : null
}

function choiceFingerprint(family, { stem = '', options = [], context = '' }) {
  if (!Array.isArray(options) || options.length < 2) throw new TypeError(`${family} 题的内容指纹需要至少两个选项`)
  const texts = options.map(option => optionText(typeof option === 'string' ? option : option?.text))
  if (texts.some(text => !text)) throw new TypeError(`${family} 题有空选项，算不出内容指纹`)
  const normalizedStem = stemText(stem)
  const normalizedContext = normalizeContentText(context)
  // 七选五各空共用一组选项、没有题干，只能靠空所在的上下文区分。
  if (family === 'seven-choices' && !normalizedStem && !normalizedContext) {
    throw new TypeError('七选五的内容指纹需要空所在的上下文（context）')
  }
  // 选项排序后再拼：选项换了顺序仍是同一道题。
  const body = [normalizedStem, normalizedContext, ...[...texts].sort()].join('\u001f')
  return fingerprint(`${CHOICE}-v${CONTENT_FINGERPRINT_VERSION}\n${body}`)
}

/**
 * 题目的内容指纹（16 位十六进制）。
 * @param {{family: string, stem?: string, options?: Array<string|{text: string}>, context?: string}} question
 *   family 用 Canonical 的 familyContractId；stem 是纯文本题干；options 是选项文字（带不带字母都行）；
 *   context 可选，七选五必填（空所在的句子或前后文）。
 */
export function questionFingerprint(question) {
  const family = question?.family
  if (!Object.hasOwn(FINGERPRINT_RULE_BY_FAMILY, family)) throw new TypeError(`不认识的题型 ${family}`)
  const rule = FINGERPRINT_RULE_BY_FAMILY[family]
  if (rule === CHOICE) return choiceFingerprint(family, question)
  throw new ContentFingerprintUnsupportedError(family)
}

/** 去掉对话原文里每轮开头的说话人标签（W: / M: / Man: …），它们不是录音里说的话。 */
export function stripSpeakerLabels(text) {
  return String(text ?? '').replace(SPEAKER_LABEL, '$1')
}

/**
 * 听力原文一句的指纹（16 位十六进制）：去掉说话人标签、首尾空白后，原文 UTF-8 的 sha256 前 16 位。
 * 不做大小写和标点规范化：句子指纹还用来对字符位置（连读标注的 from/to），文字一变位置就可能不对。
 */
export function sentenceFingerprint(en) {
  return sha256Hex(stripSpeakerLabels(en).trim()).slice(0, 16)
}

/**
 * 一整段正文的指纹（16 位十六进制；规范化后为空时是 null）：字帖等按整篇绑定题库原文时用（2026-12-10，字帖二期）。
 * 和题目指纹同一套规范化（只改写法，不改用词），所以卷子返修只动了引号、空白时指纹不变，
 * 改了字、改了答案（填好答案的全文里答案也是正文）才算原文更新。
 */
export function passageFingerprint(text) {
  const normalized = normalizeContentText(text)
  return normalized ? fingerprint(`passage-v${CONTENT_FINGERPRINT_VERSION}\n${normalized}`) : null
}
