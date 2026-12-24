#!/usr/bin/env node
// 上传小卡配图（BUB-695）。图跟着线上的共用条目走，几份卷共用；不用推 main。
//   node scripts/reading-cards/pictures.mjs plan    --dir <目录> --svgs <图目录>… [--list <名单.json>]…   只读：列出每张图对上哪个条目、哪些对不上、哪些会换掉旧图
//   node scripts/reading-cards/pictures.mjs write   --dir <目录> [--replace]     按 plan 的结果写，写完读回。有要换掉旧图的，得加 --replace
//   node scripts/reading-cards/pictures.mjs restore --dir <目录>                 回到 plan 时的样子：新加的撤掉，换掉的换回旧图
// 图的文件名是 <cardId>--<英文短名>.svg，只认前半截；名单每条是 { cardId, alsoOn }，alsoOn 是同一张图还用在哪几张卡上。
// <目录> 里 plan.json 记要写什么，before/ 是会被换掉的旧图；放仓库外面。
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { pictureProblem } from '../../server/reading-cards/pictures.mjs'

// 一次请求的大小，留在接口的 4 MB 以内。
const BATCH_BYTES = 2_500_000
const pictureId = svg => createHash('sha256').update(svg).digest('hex').slice(0, 32)
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const planFile = dir => path.join(dir, 'plan.json')
const ok = ({ status, body }, what) => {
  if (status !== 200 || !body) throw new Error(`${what}：HTTP ${status} ${body?.error ?? ''}`.trim())
  return body
}
const online = async get => {
  const body = ok(await get('/api/reading-cards/papers'), '读线上的共用条目')
  if (!body.pictures) throw new Error('线上的配图表读不出来，先查服务器日志')
  return body
}

/** 图和名单对到线上条目：entries 是要写的，absent 是线上还没有这个条目的图，problems 是图本身不行或两张图抢一个条目。 */
export function matchPictures({ svgs, lists, concepts, pictures }) {
  const alsoOn = new Map()
  for (const { cardId, alsoOn: more = [] } of lists.flat()) alsoOn.set(cardId, [...alsoOn.get(cardId) ?? [], ...more])
  const entries = []
  const [absent, problems] = [[], []]
  const taken = new Map()
  let same = 0
  for (const { name, svg } of svgs) {
    const cardId = /^(.+?)--[^/]*\.svg$/u.exec(name)?.[1]
    if (!cardId) { problems.push(`${name}：文件名应是 <cardId>--<英文短名>.svg`); continue }
    const problem = pictureProblem(svg)
    if (problem) { problems.push(`${name}：${problem}`); continue }
    const ids = [...new Set([cardId, ...alsoOn.get(cardId) ?? []])].filter(id => Object.hasOwn(concepts, id))
    if (!ids.length) absent.push(name)
    for (const id of ids) {
      if (taken.has(id)) { problems.push(`${id} 有两张图：${taken.get(id)}、${name}`); continue }
      taken.set(id, name)
      const picture = pictureId(svg)
      if (pictures[id] === picture) same += 1
      else entries.push({ id, name, picture, before: pictures[id] ?? null, title: concepts[id].title })
    }
  }
  return { entries, absent, problems, same }
}

export async function plan({ dir, svgDirs, lists = [], get, log }) {
  if (existsSync(planFile(dir))) throw new Error(`${dir} 里已经有一次计划，换一个空目录，免得盖掉留底`)
  const files = svgDirs.flatMap(from => readdirSync(from).filter(name => name.endsWith('.svg')).sort().map(name => ({ name, file: path.join(from, name) })))
  if (!files.length) throw new Error('没有找到 .svg')
  const { concepts, pictures } = await online(get)
  const found = matchPictures({ svgs: files.map(({ name, file }) => ({ name, svg: readFileSync(file, 'utf8') })), lists: lists.map(readJson), concepts, pictures })
  for (const { id, name, before, title } of found.entries) log(`${before ? '换图' : '加图'} ${id}（${title}）← ${name}`)
  for (const name of found.absent) log(`⚠ 线上还没有这个条目，先不传：${name}`)
  for (const problem of found.problems) log(`✗ ${problem}`)
  if (found.problems.length) throw new Error(`${found.problems.length} 处不对，改好再跑`)
  for (const where of ['after', 'before']) mkdirSync(path.join(dir, where), { recursive: true })
  for (const { picture, name } of found.entries) copyFileSync(files.find(file => file.name === name).file, path.join(dir, 'after', `${picture}.svg`))
  for (const picture of new Set(found.entries.map(entry => entry.before).filter(Boolean))) {
    await get.file(`/api/reading-cards/pictures/${picture}.svg`, path.join(dir, 'before', `${picture}.svg`))
  }
  writeFileSync(planFile(dir), `${JSON.stringify(found.entries, null, 1)}\n`)
  return { files: files.length, add: found.entries.filter(entry => !entry.before).length, change: found.entries.filter(entry => entry.before).length, same: found.same, absent: found.absent.length }
}

// 每个条目从 from 换成 to（null 是没有图）。线上两样都不是，就是别人动过，停下；已经是 to 的跳过，所以断了能接着跑。
async function move({ dir, from, to, get, wait, log, batchBytes = BATCH_BYTES }) {
  const entries = readJson(planFile(dir))
  const now = (await online(get)).pictures
  const moved = entries.filter(entry => entry[from] !== (now[entry.id] ?? null) && entry[to] !== (now[entry.id] ?? null))
  if (moved.length) throw new Error(`这些条目的图在计划以后被改过，没有写：${moved.map(entry => entry.id).join('、')}`)
  const todo = entries.filter(entry => entry[to] !== (now[entry.id] ?? null))
  const folder = to === 'picture' ? 'after' : 'before'
  for (let at = 0; at < todo.length;) {
    // from 写明换掉的是哪一张：核对以后别人又换过的，服务器会拒收。
    const body = { pictures: {}, remove: [], from: {} }
    for (let bytes = 0; at < todo.length; at += 1) {
      const { id, [from]: old, [to]: next } = todo[at]
      const svg = next && readFileSync(path.join(dir, folder, `${next}.svg`), 'utf8')
      bytes += svg ? JSON.stringify(svg).length : 0
      if (bytes > batchBytes && Object.keys(body.pictures).length) break
      if (svg) body.pictures[id] = svg
      else body.remove.push(id)
      if (old) body.from[id] = old
    }
    ok(await get.put('/api/reading-cards/pictures', body), '写配图')
    log(`已写 ${at}/${todo.length}`)
    await wait()
  }
  const back = (await online(get)).pictures
  const wrong = entries.filter(entry => entry[to] !== (back[entry.id] ?? null))
  if (wrong.length) throw new Error(`读回来和写的不一样：${wrong.map(entry => entry.id).join('、')}`)
  return { entries: entries.length, written: todo.length }
}

export async function write({ replace = false, ...options }) {
  const changing = readJson(planFile(options.dir)).filter(entry => entry.before)
  if (changing.length && !replace) throw new Error(`会换掉 ${changing.length} 张旧图：${changing.map(entry => entry.id).join('、')}。看过再加 --replace`)
  return move({ ...options, from: 'before', to: 'picture' })
}

export const restore = options => move({ ...options, from: 'picture', to: 'before' })

if (import.meta.main) {
  const { values, positionals: [mode] } = parseArgs({ allowPositionals: true, options: { dir: { type: 'string' }, svgs: { type: 'string', multiple: true, default: [] },
    list: { type: 'string', multiple: true, default: [] }, replace: { type: 'boolean', default: false } } })
  const run = { plan, write, restore }[mode]
  if (!run || !values.dir || (mode === 'plan' && !values.svgs.length)) throw new Error('用法：pictures.mjs plan|write|restore --dir <目录> [--svgs <图目录>]… [--list <名单.json>]… [--replace]')
  const { onlineSession } = await import('../import-pipeline/lib-done-sheet-read.mjs')
  const result = await run({ dir: path.resolve(values.dir), svgDirs: values.svgs, lists: values.list, replace: values.replace, get: await onlineSession({ write: mode !== 'plan' }),
    wait: () => new Promise(resolve => setTimeout(resolve, 1000)), log: line => console.log(line) })
  console.log(JSON.stringify(result))
}
