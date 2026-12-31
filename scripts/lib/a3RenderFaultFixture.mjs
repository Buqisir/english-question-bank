import { AsyncLocalStorage } from 'node:async_hooks'
import { appendFileSync, existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import path from 'node:path'
import { registerHooks } from 'node:module'

const rendererFile = new URL('../../server/draft-paper/paginationRenderer.mjs', import.meta.url)
const storeFile = new URL('../../server/draft-paper/draftPaperStore.mjs', import.meta.url)
const publicationFile = new URL('../../server/paper-canonical/visibility.mjs', import.meta.url)
const answerFile = new URL('../../server/answer-renderer.mjs', import.meta.url)
const productRequest = new AsyncLocalStorage()
const httpPublicationRequest = new AsyncLocalStorage()
let initialProductKey
let initialArrivals = 0
let releaseInitialFailure
const initialPairArrived = new Promise(resolve => { releaseInitialFailure = resolve })
let failInitialRender = true
const gateDirectory = process.env.A3_FIXTURE_GATE_DIR

export async function holdRequestedRender() {
  if (!gateDirectory) return
  const flag = path.join(gateDirectory, 'hold-next-render')
  if (!existsSync(flag)) return
  unlinkSync(flag)
  writeFileSync(path.join(gateDirectory, 'render-held'), '')
  const release = path.join(gateDirectory, 'release-render')
  const deadline = Date.now() + 30_000
  while (!existsSync(release) && Date.now() < deadline) await delay(25)
  if (!existsSync(release)) throw new Error('A3 fixture held render was never released')
}

export async function rejectInitialRender() {
  if (!failInitialRender) return
  failInitialRender = false
  let timer
  try {
    await Promise.race([
      initialPairArrived,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('A3 fixture did not receive both product requests')), 15_000)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
  throw Object.assign(new Error('A3 test fixture pagination timeout'), { code: 'RENDER_TIMEOUT' })
}

function trackedDatabase(open, current) {
  return (...args) => {
    const db = open(...args)
    const request = current.getStore()
    if (!request) return db
    request.opened += 1
    const close = db.close.bind(db)
    db.close = () => {
      close()
      request.closed += 1
    }
    return db
  }
}

export async function measurePublicationScope(withReader, actor, openDatabase, response, action) {
  const publication = { opened: 0, closed: 0, usedForDraftProduct: false }
  try {
    return await httpPublicationRequest.run(publication, () =>
      withReader(actor, trackedDatabase(openDatabase, httpPublicationRequest), response, action))
  } finally {
    if (gateDirectory && publication.usedForDraftProduct) {
      appendFileSync(path.join(gateDirectory, 'publication-handles.log'), JSON.stringify({
        phase: 'request-closed', opened: publication.opened, closed: publication.closed,
      }) + '\n')
    }
  }
}

export function checkDraftProductHandles(createStore, options) {
  const store = createStore({
    ...options,
    openDatabase: trackedDatabase(options.openDatabase, productRequest),
    openUserDatabase: trackedDatabase(options.openUserDatabase, productRequest),
  })
  // BUB-368: the workbench preview (?fonts=web) reaches the store through
  // getDraftPaperProductPreview; downloads and print HTML through
  // getDraftPaperProduct. Both get the same checks and log.
  for (const name of ['getDraftPaperProduct', 'getDraftPaperProductPreview']) wrapProductRequest(store, name)
  return store
}

function wrapProductRequest(store, name) {
  const getProduct = store[name]
  store[name] = (userId, draftId, product) => {
    const request = { opened: 0, closed: 0 }
    const result = productRequest.run(request, () => getProduct(userId, draftId, product))
    const publication = httpPublicationRequest.getStore()
    if (gateDirectory && publication) {
      publication.usedForDraftProduct = true
      appendFileSync(path.join(gateDirectory, 'publication-handles.log'), JSON.stringify({
        phase: 'waiting-for-product', opened: publication.opened, closed: publication.closed,
      }) + '\n')
    }
    if (product === 'student') {
      const key = JSON.stringify([userId, draftId, product])
      initialProductKey ??= key
      if (initialProductKey === key && ++initialArrivals === 2) releaseInitialFailure()
    }
    if (gateDirectory) {
      appendFileSync(path.join(gateDirectory, 'product-requests.log'), `${product}\n`)
    }
    if (request.opened !== 2 || request.closed !== 2) {
      void result.catch(() => {})
      throw new Error(`A3 fixture expected request DBs closed before render completed, opened=${request.opened}, closed=${request.closed}`)
    }
    return result
  }
}

const fixtureImport = JSON.stringify(import.meta.url)
export function useIsolatedAnswerFixture() {
  return Boolean(gateDirectory && existsSync(path.join(gateDirectory, 'allow-fixture-answer-body')))
}

const edits = new Map([
  [rendererFile.href, {
    declaration: 'export async function renderPaginatedPaper(',
    replacement: 'async function renderRealPages(',
    extra: `
import { holdRequestedRender, rejectInitialRender } from ${fixtureImport}
export async function renderPaginatedPaper(...args) {
  await rejectInitialRender()
  await holdRequestedRender()
  return renderRealPages(...args)
}
`,
  }],
  [answerFile.href, {
    declaration: 'export function buildAssembledAnswerOnlyHtml(',
    replacement: 'function buildRealAssembledAnswerOnlyHtml(',
    extra: `
import { useIsolatedAnswerFixture } from ${fixtureImport}
export function buildAssembledAnswerOnlyHtml(input) {
  // The old Canonical reading fixture has no reviewed answer sidecar.
  // Use a visibly synthetic body only to exercise concurrent product routing.
  if (useIsolatedAnswerFixture()) return answerDocument(input.paperName, '<p data-qa-answer-product>Isolated answer product fixture</p>')
  return buildRealAssembledAnswerOnlyHtml(input)
}
`,
  }],
  [publicationFile.href, {
    declaration: 'export async function withPublicationReader(',
    replacement: 'async function withUnmeasuredPublicationReader(',
    extra: `
import { measurePublicationScope } from ${fixtureImport}
export function withPublicationReader(...args) {
  return measurePublicationScope(withUnmeasuredPublicationReader, ...args)
}
`,
  }],
  [storeFile.href, {
    declaration: 'export function createDraftPaperStore(',
    replacement: 'function createCheckedStore(',
    extra: `
import { checkDraftProductHandles } from ${fixtureImport}
export function createDraftPaperStore(options) {
  return checkDraftProductHandles(createCheckedStore, options)
}
`,
  }],
])

registerHooks({
  load(url, context, nextLoad) {
    const edit = edits.get(url)
    if (!edit) return nextLoad(url, context)
    const source = readFileSync(new URL(url), 'utf8')
    if (!source.includes(edit.declaration)) throw new Error(`A3 fixture could not find ${edit.declaration}`)
    return {
      source: source.replace(edit.declaration, edit.replacement) + edit.extra,
      format: 'module',
      shortCircuit: true,
    }
  },
})
