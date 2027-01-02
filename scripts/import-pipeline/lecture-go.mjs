#!/usr/bin/env node
// Lets DeepSeek, through the OpenCode Go plan, write or change lecture drafts (BUB-798). fast-import `lecture`
// runs it when the paper was given `--lecture-writer go`; the drafts are the same files a worker would write.
//   lecture-go.mjs write <lecture work dir> <tasks.json>    [{ key, missed, earlier }]; earlier: what reviewers corrected in the last draft
//   lecture-go.mjs change <lecture work dir> <tasks.json>   [{ key, feedback }]
// One line per group on stdout, and last a JSON document { groups: [{ key, status, … }] }:
//   done      the draft passed the checks and is in its place
//   rejected  the model could not do it; a last try is in go/<key>.last.json, the draft is untouched
//   offline   no answer from the service, or the draft was changed meanwhile; nothing was written, run it again
// It stops when the program that started it is gone, and never writes over a draft it has not read.
import { appendFileSync, copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { alignQuotes, applyEdits, changeMessages, draftProblem, parseReply, writeMessages } from './lib-lecture-go.mjs'

const MODEL = 'deepseek-v4.1-flash'
const EFFORT = 'high'
const SERVICE = 'https://opencode.ai/inference/go/openai/v1/chat/completions'
const CHANGES = 5
const read = file => JSON.parse(readFileSync(file, 'utf8'))

// The cloud proxy signs these requests, so this program holds no key. A test may answer on this machine, nowhere else.
function serviceAddress() {
  const other = process.env.EQB_LECTURE_GO_URL
  if (!other) return SERVICE
  if (!['127.0.0.1', 'localhost'].includes(new URL(other).hostname)) throw new Error('EQB_LECTURE_GO_URL 只能指向本机')
  return other
}

/** This program gets the paper and the way out, not the website's or the server's secrets. */
export function goEnvironment(env = process.env) {
  const kept = ['PATH', 'HOME', 'LANG', 'TMPDIR', 'HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'EQB_LECTURE_GO_URL']
  return { ...Object.fromEntries(kept.filter(name => env[name]).map(name => [name, env[name]])), NODE_USE_ENV_PROXY: '1' }
}

/**
 * The lectures are prepared again and these groups keep their drafts: what is known about the drafts comes along, above
 * all the changes nobody has seen yet, with the drafts from before them. Not which findings were sent: a group written
 * anew has no draft from before, so an open finding is asked once more.
 */
export function carryGoState({ previous, work, carried }) {
  const from = name => path.join(previous, 'go', name), to = name => path.join(work, 'go', name)
  if (!existsSync(path.join(previous, 'go'))) return
  mkdirSync(path.join(work, 'go'), { recursive: true })
  const keep = (name, belongs) => { if (existsSync(from(name))) writeFileSync(to(name), `${JSON.stringify(read(from(name)).filter(belongs), null, 2)}\n`) }
  keep('handed.json', key => carried.includes(key))
  if (existsSync(from('usage.jsonl'))) copyFileSync(from('usage.jsonl'), to('usage.jsonl'))
  for (const round of existsSync(from('before')) ? readdirSync(from('before')) : []) {
    for (const key of carried.filter(name => existsSync(from(`before/${round}/${name}.json`)))) {
      mkdirSync(to(`before/${round}`), { recursive: true })
      copyFileSync(from(`before/${round}/${key}.json`), to(`before/${round}/${key}.json`))
    }
  }
  keep('unseen.json', ({ key }) => carried.includes(key))
}

class Offline extends Error {}
const wait = ms => new Promise(resolve => { setTimeout(resolve, ms) })

// Streamed: a long answer that is not gets cut off by the gateway (502 after some minutes, 2026-12-31).
async function askOnce(messages) {
  const response = await fetch(serviceAddress(), { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'batch-client/1.0', 'x-opencode-session': randomUUID() },
    body: JSON.stringify({ model: MODEL, reasoning_effort: EFFORT, messages, max_tokens: 128000, stream: true, stream_options: { include_usage: true } }) })
  if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status} ${(await response.text()).slice(0, 300)}`), { final: [400, 401, 402, 403, 404, 429].includes(response.status) })
  let text = '', usage = null, finish = null, rest = ''
  const line = entry => {
    if (!entry.startsWith('data:') || entry.slice(5).trim() === '[DONE]') return
    const event = JSON.parse(entry.slice(5))
    if (event.error) throw new Error(`服务报错 ${JSON.stringify(event.error).slice(0, 300)}`)
    usage = event.usage ?? usage
    for (const choice of event.choices ?? []) { text += choice.delta?.content ?? ''; finish = choice.finish_reason ?? finish }
  }
  const decoder = new TextDecoder()
  for await (const bytes of response.body) {
    const lines = (rest + decoder.decode(bytes, { stream: true })).split('\n')
    rest = lines.pop()
    for (const entry of lines) line(entry.trim())
  }
  line(rest.trim())
  if (!finish) throw new Error('回答没收完就断了')
  return { text, usage, finish }
}

async function ask(work, key, kind, messages) {
  for (let attempt = 1; ; attempt += 1) {
    const started = Date.now()
    try {
      const answer = await askOnce(messages)
      appendFileSync(path.join(work, 'go/usage.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), key, kind, seconds: Math.round((Date.now() - started) / 1000),
        input: answer.usage?.prompt_tokens ?? null, output: answer.usage?.completion_tokens ?? null, listCost: answer.usage?.opencode?.list_cost ?? null })}\n`)
      return answer
    } catch (error) {
      if (error.final || attempt === 3) throw new Offline(`${error.message}${error.cause?.message ? `（${error.cause.message}）` : ''}`)
      await wait(Number(process.env.EQB_LECTURE_GO_URL ? 10 : 5000 * attempt))
    }
  }
}

const IMAGE = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' }
function pictures(request) {
  return (request.pictureFiles ?? []).map(({ path: file }) => {
    const type = IMAGE[path.extname(file).toLowerCase()]
    if (!type) throw new Error(`题图格式发不出去：${file}`)
    return `data:${type};base64,${readFileSync(file).toString('base64')}`
  })
}

// Asks for changes until the draft passes. `first` is what to change before the first check, if anything.
async function settle({ work, key, request, options, draft, first }) {
  const changes = [], rejected = []
  // What was asked stays in the request until an answer to it could be used.
  let asking = first
  let problem = first ?? draftProblem(request, draft)
  for (let round = 0; problem; round += 1) {
    if (round === CHANGES + (first ? 1 : 0)) return { status: 'rejected', draft, problem }
    const feedback = asking ? (problem === asking ? asking : `${asking}\n\n${problem}`) : `程序检查没过，改到能过：\n${problem}`
    const { text } = await ask(work, key, 'change', changeMessages(request, draft, feedback, options))
    try {
      const reply = parseReply(text)
      const applied = applyEdits(draft, reply.edits)
      draft = alignQuotes(request, applied.draft)
      asking = null
      changes.push(...applied.changes)
      if (Array.isArray(reply.rejected)) rejected.push(...reply.rejected.filter(entry => entry && typeof entry === 'object'))
      problem = draftProblem(request, draft)
    } catch (error) {
      if (error instanceof Offline) throw error
      problem = `上次的回答用不了：${error.message}`
    }
  }
  return { status: 'done', draft, changes, rejected }
}

async function write(work, { key, missed, earlier }, request) {
  const options = { images: pictures(request), missed, earlier }
  let draft = null, why = ''
  for (let attempt = 0; attempt < 2 && !draft; attempt += 1) {
    const { text, finish } = await ask(work, key, 'write', writeMessages(request, options))
    try { draft = alignQuotes(request, parseReply(text)) } catch (error) { why = `${finish === 'length' ? '写太长被截断' : '不是合法 JSON'}：${error.message}` }
  }
  return draft ? settle({ work, key, request, options, draft }) : { status: 'rejected', draft: null, problem: why }
}

const change = (work, { key, feedback }, request) => settle({ work, key, request, options: { images: pictures(request) }, draft: read(request.draftPath), first: feedback })

// A draft that someone else handed in meanwhile stays.
function land(mode, file, draft, readAs) {
  mkdirSync(path.dirname(file), { recursive: true })
  const part = `${file}.${process.pid}.part`
  writeFileSync(part, `${JSON.stringify(draft, null, 2)}\n`)
  try {
    if (mode === 'write') linkSync(part, file)
    else if (readFileSync(file, 'utf8') !== readAs) throw new Offline('草稿在这期间被别人改过，没有动它')
    else renameSync(part, file)
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    console.log(`${file} 已经有别人交的稿子，留着`)
  } finally { rmSync(part, { force: true }) }
}

async function main([mode, work, tasksFile]) {
  const job = { write, change }[mode]
  if (!job || !tasksFile) throw new Error('用法：lecture-go.mjs write|change <讲评目录> <tasks.json>')
  mkdirSync(path.join(work, 'go'), { recursive: true })
  const parent = process.ppid
  setInterval(() => { if (process.ppid !== parent) process.exit(1) }, 500).unref()
  const groups = await Promise.all(read(tasksFile).map(async task => {
    const { key } = task
    try {
      const request = read(path.join(work, 'requests', `${key}.request.json`))
      if (mode === 'write' && existsSync(request.draftPath)) throw new Error(`${request.draftPath} 已经有稿子`)
      const readAs = mode === 'change' ? readFileSync(request.draftPath, 'utf8') : null
      const { draft, ...result } = await job(work, task, request)
      if (result.status === 'done') land(mode, request.draftPath, draft, readAs)
      else if (draft) writeFileSync(path.join(work, 'go', `${key}.last.json`), `${JSON.stringify(draft, null, 2)}\n`)
      console.log(`${key} ${result.status}`)
      return { key, ...result }
    } catch (error) {
      // One group's trouble must not lose the answers the others are waiting for.
      const status = error instanceof Offline ? 'offline' : 'rejected'
      console.log(`${key} ${status}`)
      return { key, status, problem: error.message }
    }
  }))
  console.log(JSON.stringify({ groups }, null, 2))
}

if (import.meta.main) await main(process.argv.slice(2))
