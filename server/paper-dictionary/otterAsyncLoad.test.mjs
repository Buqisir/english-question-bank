// BUB-491: the server opens the otter dictionary asynchronously. Over every real entry the result must equal
// the synchronous open, field by field, and no step may hold the event loop for long.
import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { curriculumLevelsOf, openOtterDictionary, openOtterDictionaryAsync } from './otter.mjs'
import { readCurriculumLevels } from './frequency.mjs'
import { readSenseEntries } from './senseQueue.mjs'
import { createPaperDictionaryRuntime } from './runtime.mjs'
import { otterGateAnswer, otterGated } from './otterGate.mjs'
import { createBackgroundTurns } from '../search/backgroundTurns.mjs'
import { runSliced } from '../search/libraryScan.mjs'
import { entryProjectionOf } from './otterEntryProjection.mjs'
import { loadEntryMetaAsync, metaFromProjection } from './otterInsightsEngine.mjs'
import { leastHeld, watchMainThread } from '../../scripts/lib/threadHeld.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

test('the asynchronous open equals the synchronous one for every real entry', async () => {
  const sync = openOtterDictionary(rootDir)
  const stats = {}
  const loaded = await openOtterDictionaryAsync(rootDir, { stats })
  const entries = sync.listEntries()
  assert.ok(entries.length > 5000, `expected the bundled dictionary, got ${entries.length} entries`)
  assert.equal(stats.files, entries.length)
  assert.deepEqual(loaded.listEntries(), entries)
  assert.equal(loaded.available, sync.available)
  assert.equal(loaded.phrasesAvailable, sync.phrasesAvailable)
  assert.deepEqual(loaded.senseEntries, sync.senseEntries)
  assert.deepEqual(loaded.curriculumLevels, sync.curriculumLevels)
  const surfaces = new Set()
  for (const { entryId, headword, variants, forms } of entries) {
    assert.deepEqual(loaded.entryById(entryId), sync.entryById(entryId), entryId)
    for (const surface of [headword, ...variants, ...forms.map(item => item.form)]) surfaces.add(surface)
  }
  for (const surface of surfaces) {
    assert.equal(loaded.findId(surface), sync.findId(surface), surface)
    assert.deepEqual(loaded.search(surface, null), sync.search(surface, null), surface)
  }
  const papers = new Set(entries.flatMap(entry => [...(loaded.entryById(entry.entryId)?.senses ?? [])]
    .flatMap(sense => sense.examples.map(example => example.source?.paperId)).filter(Boolean)))
  for (const paperId of papers) assert.equal(loaded.paperLabel(paperId), sync.paperLabel(paperId), paperId)
})

test('the shared projections equal what the sense queue and the board read themselves', async () => {
  const loaded = await openOtterDictionaryAsync(rootDir)
  const own = readSenseEntries(rootDir)
  assert.equal(loaded.senseEntries.size, own.size)
  for (const [entryId, entry] of own) assert.deepEqual(loaded.senseEntries.get(entryId), entry, entryId)
  assert.deepEqual(loaded.curriculumLevels, readCurriculumLevels(rootDir))
  // Only the three curriculum tags count as 高中词 levels.
  const levels = curriculumLevelsOf({ entries: [
    { headword: 'apple', curriculumTag: 'required' }, { headword: 'pear', curriculumTag: 'beyond' },
    { headword: 'plum', curriculumTag: 'initial' }, { headword: 'fig' },
  ] })
  assert.deepEqual([...levels.keys()].sort(), ['apple', 'plum'])
})

// 词典第二档的 worker 不再读词条目录，从这一份拿投影（规划线程定 C）：还原出的元数据必须和读词条目录的一字不差。
test('the insights worker projection equals the entries-dir metadata', async () => {
  const loaded = await openOtterDictionaryAsync(rootDir)
  let pauses, bytes
  const held = await leastHeld(50, async () => {
    pauses = 0
    const main = watchMainThread()
    bytes = await entryProjectionOf(loaded, { sliceMs: 1, pause: () => { pauses += 1; return new Promise(resolve => setImmediate(resolve)) } })
    return main.stop()
  })
  // The whole of it can take under 50 ms on a fast machine, so the limit alone would not notice a build in one go.
  assert.ok(pauses >= 3, `the projection gives way as it goes (${pauses} times)`)
  assert.ok(held < 50, `projection slices stay short (${held.toFixed(1)} ms)`)
  const copy = new Uint8Array(bytes).buffer
  const [projected, own] = await Promise.all([metaFromProjection(copy), loadEntryMetaAsync(rootDir)])
  assert.equal(projected.lexicon.version, own.lexicon.version)
  assert.deepEqual([...projected.lexicon.knownEntries].sort(), [...own.lexicon.knownEntries].sort())
  assert.deepEqual(projected.phrases, own.phrases)
  // 词汇报告：两边的派生拆解一样，而且真的拆得到（restoration ← restore）。
  const [there, here] = [projected.vocabWords(), own.vocabWords()]
  let derived = 0
  for (const { headword } of loaded.listEntries()) {
    const form = headword.toLowerCase()
    assert.deepEqual(there.derivedFrom(form), here.derivedFrom(form), form)
    if (there.derivedFrom(form)) derived += 1
  }
  assert(derived > 500, `${derived} derived headwords`)
  assert.deepEqual(there.derivedFrom('restoration'), ['restore'])
  for (const { entryId } of loaded.listEntries()) {
    assert.equal(projected.posOf(entryId), own.posOf(entryId), entryId)
    assert.equal(projected.headwordOf(entryId), own.headwordOf(entryId), entryId)
  }
})

test('opening never holds the event loop for long', async () => {
  const held = await leastHeld(60, async () => {
    const main = watchMainThread()
    await openOtterDictionaryAsync(rootDir)
    return main.stop()
  })
  // Slices are ~5 ms; the bound leaves room for a slow CI runner.
  assert.ok(held < 60, `event loop held for ${held.toFixed(1)} ms`)
})

test('through the turn queue it rests while it reads, other builds go on, and the result is the same', async () => {
  const turns = createBackgroundTurns({ tasks: ['otter-dictionary', 'other'] })
  let steps = 0
  let loaded = false
  let stepsWhileLoading = 0
  const other = runSliced((function* () {
    while (!loaded) { steps += 1; yield }
  })(), { task: 'other', sliceMs: 0, turns })
  const ticket = turns.enter('otter-dictionary')
  let dictionary
  try {
    dictionary = await openOtterDictionaryAsync(rootDir, { pause: ticket.turn, rest: ticket.rest })
    stepsWhileLoading = steps
  } finally { ticket.leave(); loaded = true }
  await other
  assert.ok(stepsWhileLoading > 0, 'another build runs while the files are read')
  assert.deepEqual(dictionary.listEntries(), openOtterDictionary(rootDir).listEntries())
})

test('the runtime waits for the load, reports it and retries a failed one', async () => {
  let fail = true
  const events = []
  const runtime = createPaperDictionaryRuntime({
    rootDir, env: { QUESTION_BANK_PAPER_DICTIONARY_ENABLED: '1' }, otterLoad: 'async', otterRetryMs: 20,
    loadOtterAsync: async (root, options) => {
      if (fail) { fail = false; throw new Error('entry file unreadable') }
      return openOtterDictionaryAsync(root, options)
    },
    onOtterLoad: event => events.push(event),
  })
  try {
    assert.equal(runtime.otter, null)
    assert.equal(await runtime.whenOtterReady(1_000), 'failed')
    assert.equal(events[0].status, 'failed')
    assert.equal(runtime.otter, null)
    const deadline = Date.now() + 30_000
    while (runtime.otterStatus() !== 'ready' && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 20))
      await runtime.whenOtterReady(5_000)
    }
    assert.equal(runtime.otterStatus(), 'ready')
    assert.ok(runtime.otter.available)
    const ready = events.find(event => event.status === 'ready')
    assert.ok(ready.entries > 5000 && ready.files === ready.entries && Number.isFinite(ready.maxSliceMs))
    assert.equal(runtime.otterDictionary(), runtime.otter)
  } finally {
    runtime.close()
  }
})

test('a disabled dictionary is not loaded and is not waited for', async () => {
  const runtime = createPaperDictionaryRuntime({ rootDir, env: { QUESTION_BANK_PAPER_DICTIONARY_ENABLED: 'off' }, otterLoad: 'async' })
  try {
    assert.equal(await runtime.whenOtterReady(1_000), 'disabled')
    assert.equal(runtime.otter, null)
  } finally {
    runtime.close()
  }
})

test('a throwing listener neither leaks a rejection nor stops the retries; close stops them', async () => {
  let attempts = 0
  const unhandled = []
  const onUnhandled = error => unhandled.push(error)
  process.on('unhandledRejection', onUnhandled)
  const runtime = createPaperDictionaryRuntime({
    rootDir, env: { QUESTION_BANK_PAPER_DICTIONARY_ENABLED: '1' }, otterLoad: 'async', otterRetryMs: 10,
    loadOtterAsync: async () => { attempts += 1; throw new Error('entry file unreadable') },
    onOtterLoad: () => { throw new Error('listener broke') },
  })
  try {
    const deadline = Date.now() + 5_000
    while (attempts < 3 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
    assert.ok(attempts >= 3, `retried ${attempts} times`)
  } finally {
    runtime.close()
  }
  const closedAt = attempts
  await new Promise(resolve => setTimeout(resolve, 80))
  process.off('unhandledRejection', onUnhandled)
  assert.ok(attempts <= closedAt + 1, 'no retries are scheduled after close')
  assert.deepEqual(unhandled, [])
})

test('the request gate: which routes wait, and what loading and failed answer', async () => {
  for (const [method, pathname] of [['GET', '/api/paper-dictionary/entry'], ['POST', '/api/paper-dictionary/sense-annotations'],
    ['GET', '/api/paper-dictionary/sense-queue/paper-x'], ['POST', '/api/vocabulary-notebook/words'], ['POST', '/api/listening-dictations']]) {
    assert.ok(otterGated(method, pathname), `${method} ${pathname} waits for the dictionary`)
  }
  for (const [method, pathname] of [['GET', '/api/vocabulary-notebook/words'], ['DELETE', '/api/listening-dictations/d1'],
    ['HEAD', '/api/listening-dictations/d1/audio'], ['GET', '/api/listening-dictations'], ['GET', '/api/paper-dictionaryx'],
    ['GET', '/api/public/health']]) {
    assert.ok(!otterGated(method, pathname), `${method} ${pathname} does not wait`)
  }
  const waits = []
  const runtimeIn = status => ({ whenOtterReady: async ms => { waits.push(ms); return status } })
  assert.equal(await otterGateAnswer(runtimeIn('ready'), 'GET', '/api/paper-dictionary/entry', 2_000), null)
  assert.equal(await otterGateAnswer(runtimeIn('disabled'), 'GET', '/api/paper-dictionary/entry', 2_000), null)
  assert.equal((await otterGateAnswer(runtimeIn('loading'), 'GET', '/api/paper-dictionary/entry', 2_000)).code, 'DICTIONARY_LOADING')
  assert.equal((await otterGateAnswer(runtimeIn('failed'), 'POST', '/api/vocabulary-notebook/words', 2_000)).code,
    'DICTIONARY_UNAVAILABLE')
  waits.length = 0
  assert.equal(await otterGateAnswer(runtimeIn('loading'), 'GET', '/api/vocabulary-notebook/words', 2_000), null)
  assert.deepEqual(waits, [], 'an ungated request never waits')
  // A real load in progress: the gate waits the given time, then answers loading.
  let release
  const runtime = createPaperDictionaryRuntime({
    rootDir, env: { QUESTION_BANK_PAPER_DICTIONARY_ENABLED: '1' }, otterLoad: 'async',
    loadOtterAsync: () => new Promise(resolve => { release = resolve }),
  })
  try {
    const started = Date.now()
    const answer = await otterGateAnswer(runtime, 'GET', '/api/paper-dictionary/entry', 60)
    assert.equal(answer.code, 'DICTIONARY_LOADING')
    assert.ok(Date.now() - started >= 50, 'it waited before answering')
  } finally {
    release?.(openOtterDictionary(rootDir))
    runtime.close()
  }
})
