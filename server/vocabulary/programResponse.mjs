// 词汇课程接口的回包（BUB-706）：整本词表 3,000 个词，JSON 7 MB。原来每次请求都在主线程一口气读库、拼、序列化，卡 0.2–1.9 秒。
// 现在头一次按批拼，中间让出，直接喂给异步 gzip；只存压缩好的字节（两本共约 1 MB），词表没换就直接回。
import { once } from 'node:events'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip, createGzip } from 'node:zlib'
import { startNamed } from '../observability.mjs'
import { negotiatePaperOpenEncoding, setPaperOpenVary } from '../paper-browse/paperBrowseMedia.mjs'
import { getVocabularyProgramHead, listVocabularyProgramEntries } from './vocabularyStore.mjs'

export const PROGRAM_BATCH_ENTRIES = 50

const responses = new Map() // 词表 id → { stamp, bytes }
const building = new Map() // 词表 id + stamp → Promise

// 导入会删掉整本重写，词表那一行的 updated_at（毫秒）必变。不用 data_version：发卷也写同一个库，它总在变。
const programStamp = (db, programId) => {
  const row = db.prepare('SELECT version, updated_at FROM vocabulary_programs WHERE id = ?').get(programId)
  return row ? JSON.stringify([row.version, row.updated_at]) : null
}

function named(work) {
  const end = startNamed('vocabulary-program')
  try { return work() } finally { end() }
}

// 每批一条短查询，让出时不开着读事务，不挡别人写这个库。
async function gzipProgram(db, programId) {
  const gzip = createGzip()
  const chunks = []
  gzip.on('data', chunk => chunks.push(chunk))
  const ended = once(gzip, 'end')
  ended.catch(() => {})
  const write = text => new Promise((resolve, reject) => { gzip.write(text, error => error ? reject(error) : resolve()) })
  try {
    const { head, source } = named(() => getVocabularyProgramHead(db, programId))
    await write(`{"program":${JSON.stringify(head).slice(0, -1)},"entries":[`)
    let after = null
    for (let first = true; ; first = false) {
      const { text, next } = named(() => {
        const page = listVocabularyProgramEntries(db, programId, source, { after, limit: PROGRAM_BATCH_ENTRIES })
        return { text: page.entries.map(entry => JSON.stringify(entry)).join(','), next: page.next }
      })
      if (text) await write(first ? text : `,${text}`)
      if (!next) break
      after = next
    }
    gzip.end(']}}')
    await ended
    return Buffer.concat(chunks)
  } finally { gzip.destroy() }
}

// 拼完再看一次词表换没换，换了就重拼；又换了就一口气拼一份给这次用，不留着。
async function buildResponse(openDatabase, programId, stamp) {
  const db = openDatabase({ readOnly: true })
  try {
    let current = stamp
    for (let attempt = 0; attempt < 2 && current; attempt += 1) {
      let bytes = null
      let failure = null
      try { bytes = await gzipProgram(db, programId) } catch (error) { failure = error }
      const now = programStamp(db, programId)
      if (now === current) {
        if (failure) throw failure
        responses.set(programId, { stamp: current, bytes })
        return bytes
      }
      current = now
    }
    if (!current) return null
    const body = named(() => {
      db.exec('BEGIN')
      try {
        const program = getVocabularyProgramHead(db, programId)
        return program && JSON.stringify({ program: { ...program.head, entries: listVocabularyProgramEntries(db, programId, program.source).entries } })
      } finally { db.exec('ROLLBACK') }
    })
    if (!body) return null
    const chunks = []
    await pipeline(Readable.from([body]), createGzip(), async source => { for await (const chunk of source) chunks.push(chunk) })
    return Buffer.concat(chunks)
  } finally { db.close() }
}

/** 这本词表的回包 `{"program":…}`，gzip 过的；没有这本回 null。 */
export async function readVocabularyProgramResponse(openDatabase, programId) {
  const db = openDatabase({ readOnly: true })
  let stamp
  try { stamp = programStamp(db, programId) } finally { db.close() }
  if (!stamp) return null
  const kept = responses.get(programId)
  if (kept?.stamp === stamp) return kept.bytes
  const key = JSON.stringify([programId, stamp])
  if (!building.has(key)) {
    building.set(key, buildResponse(openDatabase, programId, stamp).finally(() => building.delete(key)))
  }
  return building.get(key)
}

/** 收 gzip 的直接给存的字节；不收的边解压边给。 */
export async function sendVocabularyProgramResponse({ request, response }, bytes) {
  const gzip = negotiatePaperOpenEncoding(request?.headers?.['accept-encoding']) === 'gzip'
  setPaperOpenVary(response)
  response.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    ...(gzip ? { 'content-encoding': 'gzip', 'content-length': bytes.length } : {}),
  })
  if (gzip) {
    response.end(bytes)
    return
  }
  try {
    await pipeline(Readable.from([bytes]), createGunzip(), response)
  } catch (error) {
    // 对方中途关了页面，不是我们出错。
    if (error?.code !== 'ERR_STREAM_PREMATURE_CLOSE' && error?.code !== 'ERR_STREAM_UNABLE_TO_PIPE') throw error
  }
}
