#!/usr/bin/env node
// The short-draft writer's one command (BUB-784): fill in the full draft, run the checks the merge runs, and
// say in one go what does not hold.
//   lecture-short.mjs check <lecture work dir> <group>
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { validateNck1StagedAnalysis } from '../../server/import-review/nck1AnalysisProjection.mjs'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { completeStagedDraft } from './lecture-redo.mjs'
import { expandLecture, lectureHasShortForm, ShortLectureError } from './lib-lecture-short.mjs'
import { shortBrief } from './lib-lecture-short-brief.mjs'

const SETTINGS = ['off', 'on']
/** `--short-lectures on|off`; null without the flag. */
export function askedShortLectures(args) {
  const index = args.indexOf('--short-lectures')
  if (index === -1) return null
  if (!SETTINGS.includes(args[index + 1])) throw new Error('--short-lectures 只收 on（讲评写短稿，程序补齐）或 off（照旧写全稿）')
  return args[index + 1]
}

const files = (work, key) => ({ request: path.join(work, 'requests', `${key}.request.json`), brief: path.join(work, 'short', `${key}.md`),
  short: path.join(work, 'short', `${key}.json`), receipt: path.join(work, 'short', `${key}.expanded.json`) })
const read = file => JSON.parse(readFileSync(file, 'utf8'))
const digest = file => sha256(readFileSync(file))

/** Writes what the writer of this group reads; null when the group has no short form. */
export function writeShortBrief(work, key) {
  if (!lectureHasShortForm(key)) return null
  const { request, brief, short } = files(work, key)
  mkdirSync(path.dirname(brief), { recursive: true })
  writeFileSync(brief, shortBrief(read(request)))
  return { brief, short }
}

/** The file a fix of this group belongs in: its short draft when the full one came from it. */
export const lectureSource = (work, key, draft) => existsSync(files(work, key).short) ? files(work, key).short : draft

/** `off`: the full drafts count from here on. The short ones are put aside, so nothing expands over a full draft again. */
export function putShortDraftsAside(work) {
  const folder = path.join(work, 'short')
  if (!existsSync(folder)) return null
  const aside = `${folder}-off-${Date.now()}`
  renameSync(folder, aside)
  return aside
}

// JSON.parse keeps the last of two equal keys and says nothing.
function repeatedKeys(text) {
  const repeated = []
  const open = []
  for (const [token, , colon] of text.matchAll(/"(\\.|[^"\\])*"(\s*:)?|[{}[\]]/gu)) {
    if (token === '{' || token === '[') open.push(new Set())
    else if (token === '}' || token === ']') open.pop()
    else if (colon) {
      const key = JSON.parse(token.slice(0, -colon.length))
      if (open.at(-1).has(key)) repeated.push(key)
      open.at(-1).add(key)
    }
  }
  return repeated
}

/** Fills in and checks one group, then writes its full draft. Throws ShortLectureError; the full draft is then left as it was. */
export function expandDraft(work, key) {
  const { request: requestFile, short, receipt } = files(work, key)
  const request = read(requestFile)
  // Someone's hand-made change lives only in the full draft: neither the writer's check nor a rerun may write over it.
  if (existsSync(request.draftPath) && (!existsSync(receipt) || read(receipt).draft !== digest(request.draftPath))) {
    throw new ShortLectureError([`全稿 ${request.draftPath} 有人直接改过。把那处改动写回 ${short}，删掉全稿再运行`])
  }
  let written
  try { written = read(short) } catch (error) { throw new ShortLectureError([`${short} 不是合法 JSON：${error.message}`]) }
  const repeated = repeatedKeys(readFileSync(short, 'utf8'))
  if (repeated.length) throw new ShortLectureError([`同一个对象里写了两遍，只会留下后一个：${repeated.join('、')}`])
  const full = expandLecture(request, written)
  try { validateNck1StagedAnalysis(request, completeStagedDraft(key, full, request) ?? full) } catch (error) {
    throw new ShortLectureError([`补齐后没过讲评检查：${error.message}`])
  }
  mkdirSync(path.dirname(request.draftPath), { recursive: true })
  writeFileSync(request.draftPath, `${JSON.stringify(full, null, 2)}\n`)
  writeFileSync(receipt, `${JSON.stringify({ short: digest(short), draft: digest(request.draftPath) })}\n`)
  return request.draftPath
}

/**
 * Brings the full draft up to its short draft before a merge. Null when there is nothing to do, else what is
 * wrong. A full draft someone edited by hand is kept unless the short one changed too: then neither may win.
 */
export function refreshDraft(work, key) {
  const { request, short, receipt } = files(work, key)
  if (!existsSync(short)) return null
  const { draftPath } = read(request)
  const last = existsSync(receipt) ? read(receipt) : null
  if (last?.short === digest(short) && existsSync(draftPath)) return null
  try { expandDraft(work, key) } catch (error) {
    if (!(error instanceof ShortLectureError)) throw error
    return [`${key}（改 ${short}）：`, ...error.problems.map(problem => `- ${problem}`)].join('\n')
  }
  return null
}

if (import.meta.main) {
  const [command, work, key, ...rest] = process.argv.slice(2)
  if (command !== 'check' || !work || !key || rest.length) {
    console.error('Usage: lecture-short.mjs check <lecture work dir> <group>')
    process.exit(64)
  }
  try { console.log(`✓ ${key} 短稿已补齐并过检查：${expandDraft(path.resolve(work), key)}`) } catch (error) {
    if (!(error instanceof ShortLectureError)) throw error
    console.error(`${key} 短稿有 ${error.problems.length} 处要改：\n${error.problems.map(problem => `- ${problem}`).join('\n')}`)
    process.exit(65)
  }
}
