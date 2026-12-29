// 词汇报告待判清单（BUB-634）：缺判的篇攒在一个文件夹里，一份卷一个文件，判的人照它补，补完随下一次推送上线，
// 上线后再查一遍，不缺了文件就删掉。里面带考题正文，只放项目文件夹的 private/，不进仓库。
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { splitSentences } from '../../../shared/paper-selection/segmentation.mjs'
import { classifyPassage, lowercasedForms, noteSpansToJudge, sentenceSha } from '../../../server/paper-dictionary/vocabReport.mjs'

const HOME = '/mnt/project-files/otter-dictionary/vocab-report/private'
export const pendingDir = (env = process.env) => env.OTTER_VOCAB_PENDING || path.join(HOME, 'pending')

export const readPending = (dir = pendingDir()) => !existsSync(dir) ? [] : readdirSync(dir).filter(name => /^paper-[a-z0-9-]+\.json$/u.test(name)).sort()
  .map(name => JSON.parse(readFileSync(path.join(dir, name), 'utf8')))

/**
 * 记下一份卷现在缺哪几篇，不缺就把它的文件删掉。同一篇同一个原因再报，发现日期不变。
 * texts 有就带上缺的那几篇，补判时不用再去取。→ 写到哪；没有项目文件夹的机器返回 null。
 * local：按本机检出的判断表算的，和页面可能对不上，清单既不加也不删，返回 false。
 */
export function recordGaps({ paperId, version, gaps, texts = null, local = false }, { dir = pendingDir(), now = new Date() } = {}) {
  if (local) return false
  if (!existsSync(path.dirname(dir))) return null
  const file = path.join(dir, `${paperId}.json`)
  const before = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null
  if (!gaps.length) {
    if (before) rmSync(file)
    return file
  }
  const today = now.toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })
  const kept = before?.version === version ? before.texts : null
  const text = Object.fromEntries(gaps.flatMap(({ family }) => (texts?.[family] ?? kept?.[family] ? [[family, texts?.[family] ?? kept[family]]] : [])))
  mkdirSync(dir, { recursive: true })
  writeFileSync(file, `${JSON.stringify({ paperId, version, gaps: gaps.map(gap => ({ ...gap,
    found: before?.gaps.find(({ family, reason }) => family === gap.family && reason === gap.reason)?.found ?? today })), ...(Object.keys(text).length ? { texts: text } : {}) }, null, 1)}\n`)
  return file
}

/**
 * 一篇的补判草稿。old 是上次判它的原料（有正文、专名、写明意思的词），没有就是从头判。
 * 字变了的篇只改了几句：旧判断照用，句子没变的词不再问，只列新句子里的人名地名和全库都没归过类的词。
 * → { item: 填好旧判断的原料, todo: [{ word, why, left, right }], dropped: [旧判断里现在找不到的] }
 * todo 里 why 是 note-span 的，问的是中文注释管到哪几个词。
 */
export function draftPassage({ family, text, old = null, tables, lexicon, lowercased = lowercasedForms([text]) }) {
  const sentences = source => { let at = 0; return source.split('\n').flatMap(line => { const from = at; at += line.length + 1; return splitSentences(line).map(item => ({ start: from + item.start, end: from + item.end, sha: sentenceSha(item.text) })) }) }
  const here = sentences(text)
  const same = new Set(old ? sentences(old.text).map(({ sha }) => sha) : [])
  const now = new Set(here.map(({ sha }) => sha))
  const curly = text.replaceAll("'", '’')
  const found = part => curly.includes(part.replaceAll("'", '’'))
  const names = (old?.names ?? []).filter(found)
  const asked = (old?.asked ?? []).filter(found)
  const glossed = (old?.glossed ?? []).filter(found)
  const at = (old?.at ?? []).filter(([, sha]) => now.has(sha))
  const defs = Object.fromEntries(Object.entries(old?.defs ?? {}).filter(([form]) => found(form) || curly.toLowerCase().includes(form)))
  const dropped = [...(old?.names ?? []).filter(name => !names.includes(name)).map(name => `专名 ${name}`), ...(old?.asked ?? []).filter(phrase => !asked.includes(phrase)).map(phrase => `猜词题 ${phrase}`),
    ...(old?.at ?? []).filter(row => !at.includes(row)).map(([surface]) => `按位置定的 ${surface}`), ...Object.keys(old?.defs ?? {}).filter(form => !(form in defs)).map(form => `写明意思的 ${form}`)]
  const item = { names, noted: old?.noted ?? [], ...(glossed.length ? { glossed } : {}), defs, asked, ...(old?.pinyin ? { pinyin: old.pinyin } : {}), ...(at.length ? { at } : {}), text }
  // 给一个对不上的指纹：新出现的句中大写词才会列成待核。
  const judgment = old ? { textSha: '', names, noted: item.noted, glossed, asked, pinyin: item.pinyin, at } : null
  const seen = new Set()
  const sentenceAt = at => here.find(({ start, end }) => start <= at && at < end)?.sha
  const { tokens } = classifyPassage(text, { family, judgment, lexicon, tables, lowercased })
  const todo = tokens.flatMap(token => {
    const word = text.slice(token.start, token.end)
    if (token.class !== 'pending' || seen.has(word) || token.form in defs) return []
    if (token.why === 'name-or-word' && same.has(sentenceAt(token.start))) return []
    seen.add(word)
    return [{ word, why: token.why, left: text.slice(Math.max(0, token.start - 40), token.start), right: text.slice(token.end, token.end + 40) }]
  })
  // 注释前面还有标红标黄的词：default mode (默认模式) 管两个词，写进 glossed；cognitive neuroscientist (神经科学家) 只管后一个，不写。
  for (const { start, end } of noteSpansToJudge(text, tokens)) {
    if (!same.has(sentenceAt(start))) todo.push({ word: text.slice(start, end), why: 'note-span', left: text.slice(Math.max(0, start - 40), start), right: text.slice(end, end + 40) })
  }
  return { item, todo, dropped }
}
