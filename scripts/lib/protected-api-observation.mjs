import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const requireFromApp = createRequire(new URL('../../app/package.json', import.meta.url))
const ts = requireFromApp('typescript')

// The native transport is centralized. Exceptions identify the exact input
// expression, so other calls in the same file still need observation.
const allowed = new Map([
  ['app/src/services/httpClient.ts', new Map([['input', 'shared observed transport']])],
  ['app/src/services/vocabulary.ts', new Map([
    ['`/api/public/vocabulary/dictation/${encodeURIComponent(shareId)}`', 'public dictation share'],
    ['`/api/public/vocabulary/listen/${encodeURIComponent(shareId)}`', 'public audio share'],
  ])],
  ['app/src/features/listening-notebook/api.ts', new Map([
    ['`/api/public/listening-notebooks/${encodeURIComponent(shareId)}`', 'public notebook share'],
  ])],
  ['app/src/features/vocabulary-listen/vocabularyAudioVariants.ts', new Map([
    ['`${BRITISH_AUDIO_ROOT}/ready.json`', 'static audio readiness manifest'],
  ])],
  ['app/src/features/vocabulary-notebook/VocabularyNotebookPage.tsx', new Map([
    ['`/paper-assets/${encodeURIComponent(paperId)}/latest/paper-asset.json`', 'archived static paper asset, outside the API'],
    ['`/paper-assets/${encodeURIComponent(paperId)}/paper-asset.json`', 'archived static fallback, outside the API'],
  ])],
  ['app/src/shared-ui/papersurface/paperFontBytes.ts', new Map([
    ['asset.path', 'font manifest asset with its own byte integrity check'],
  ])],
  ['app/src/qa/mountCanonicalReadingSurface.tsx', new Map([
    ["'/qa/canonical-reading-consumption.json'", 'static QA fixture'],
  ])],
  ['app/src/qa/mountCanonicalApplicationWritingSurface.tsx', new Map([
    ["'/qa/canonical-application-writing-consumption.json'", 'static QA fixture'],
  ])],
  ['app/src/qa/mountCanonicalContinuationWritingSurface.tsx', new Map([
    ["'/qa/canonical-continuation-writing-consumption.json'", 'static QA fixture'],
  ])],
])

const nativeNames = new Set(['fetch', 'XMLHttpRequest'])
const supportedSource = /\.(?:[mc]?[jt]s|[jt]sx)$/u

export function findUnobservedFetch(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const failures = []
  function inspect(node) {
    const parent = node.parent
    const identifier = ts.isIdentifier(node) && nativeNames.has(node.text)
    const indexed = ts.isStringLiteralLike(node) && nativeNames.has(node.text)
      && ts.isElementAccessExpression(parent) && parent.argumentExpression === node
    if (identifier || indexed) {
      const expression = (parent && (ts.isPropertyAccessExpression(parent) || indexed)) ? parent : node
      const owner = expression.parent
      if (!ts.isTypeQueryNode(owner)) {
        const input = ts.isCallExpression(owner) && owner.expression === expression && ts.isIdentifier(expression)
          && expression.text === 'fetch' ? owner.arguments[0]?.getText(source) : undefined
        if (!input || !allowed.get(file)?.has(input)) {
          const { line, character } = source.getLineAndCharacterOfPosition(expression.getStart(source))
          failures.push(`${file}:${line + 1}:${character + 1} ${expression.getText(source)} must use the observed HTTP client`)
        }
      }
    }
    ts.forEachChild(node, inspect)
  }
  inspect(source)
  return failures
}

export function checkProtectedApiObservation(root) {
  const failures = []
  for (const directory of ['app/src', 'shared']) {
    const entries = readdirSync(path.join(root, directory), { recursive: true, withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isFile() || !supportedSource.test(entry.name)) continue
      const filename = path.join(entry.parentPath, entry.name)
      failures.push(...findUnobservedFetch(path.relative(root, filename), readFileSync(filename, 'utf8')))
    }
  }
  return failures.sort()
}
