// Loaded into every Node process a command starts (NODE_OPTIONS). It keeps them on this machine, and where
// freeze-products.mjs would open a browser it writes blank PDFs instead, with the page counts the check asks for.
import { appendFileSync, existsSync, readFileSync, writeFileSync, writeSync } from 'node:fs'
import { registerHooks } from 'node:module'
import net from 'node:net'
import path from 'node:path'

const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) {
  const [first] = Array.isArray(args[0]) ? args[0] : args
  const host = typeof first === 'object' ? first?.host ?? (first?.path ? null : 'localhost') : typeof args[1] === 'string' ? args[1] : 'localhost'
  if (host !== null && !/^(?:127\.\d+\.\d+\.\d+|localhost|::1)$/u.test(host)) throw new Error(`检查里不许连到这台机器以外：${host}`)
  return Reflect.apply(connect, this, args)
}

// What a command declares to the shared finish is written down, for the check to compare with a table. A wrong
// declaration mostly shows only on a paper that needs the right one.
const NOTED = {
  'lib-repair-finish.mjs': { finishRepair: ([{ printed = false, without = [], change, push = {} }]) => ({ printed, without, change: { ...change, files: [...new Set(change.files)].sort(), ...(change.answers ? { answers: change.answers.map(({ questionId }) => questionId) } : {}) },
    push: { ...push, ...(push.retainedFiles ? { retainedFiles: push.retainedFiles.length } : {}) } }), sameContent: ([, , parts]) => parts },
  'search-metadata-redo.mjs': { assertProductManifestKept: () => 'called' },
}
globalThis.noteAsked = (name, given) => appendFileSync(process.env.EQB_REPAIR_WHOLE_ASKED, `${JSON.stringify([name, Object.assign({}, ...Object.values(NOTED))[name](given)])}\n`)
const { EQB_REPAIR_WHOLE_ISSUE: issue } = process.env
registerHooks({ load(url, context, next) {
  const loaded = next(url, context), names = Object.keys(NOTED[path.basename(new URL(url).pathname)] ?? {})
  if (!names.length) return loaded
  let source = String(loaded.source)
  const wrap = (name, body) => {
    const declared = `export function ${name}(`
    if (source.split(declared).length !== 2) throw new Error(`检查要记下 ${name} 收到的说明，它的写法变了`)
    source = source.replace(declared, `export function ${name}(...given) { ${body} }\nfunction ${name}Itself(`)
  }
  for (const name of names) wrap(name, `noteAsked('${name}', given); return ${name}Itself(...given)`)
  // The import finds something wrong with the changed paper.
  if (issue && names.includes('finishRepair')) wrap('rebindRecords', `return { ...rebindRecordsItself(...given), issues: [{ message: ${JSON.stringify(issue)} }] }`)
  return { ...loaded, source }
} })

if (/\/freeze-products\.mjs$/u.test(process.argv[1] ?? '')) {
  const { standInFreeze } = await import('./fixture.mjs')
  const args = process.argv.slice(2)
  appendFileSync(process.env.EQB_REPAIR_WHOLE_FROZEN, `${JSON.stringify(args)}\n`)
  // A repair that goes wrong on the way: a file nobody asked to change is saved again in another form.
  const { EQB_REPAIR_WHOLE_SPOILS: spoils } = process.env, spoiled = spoils && path.join(args[1], spoils)
  if (spoiled) writeFileSync(spoiled, JSON.stringify(JSON.parse(readFileSync(spoiled, 'utf8')), null, 1))
  // Page breaks set by hand that no longer fit: the program fails until the plan of that edition is gone.
  const { EQB_REPAIR_WHOLE_OUTGROWN: outgrown } = process.env, plan = path.join(args[1], 'pagination-plan.json')
  if (outgrown && existsSync(plan) && JSON.parse(readFileSync(plan, 'utf8')).editions[outgrown]) {
    writeSync(2, `${outgrown}: 未在有界搜索内找到合格的排版\n`)
    process.exit(1)
  }
  const { status, stdout, stderr } = standInFreeze(JSON.parse(process.env.EQB_REPAIR_WHOLE_PAGES))(args)
  writeSync(1, `${stdout}\n`)
  writeSync(2, stderr)
  process.exit(status)
}
