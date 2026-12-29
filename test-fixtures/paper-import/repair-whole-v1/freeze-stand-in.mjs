// Loaded into every Node process a command starts (NODE_OPTIONS). It keeps them on this machine, and where
// freeze-products.mjs would open a browser it writes blank PDFs instead, with the page counts the check asks for.
import { appendFileSync, existsSync, readFileSync, writeFileSync, writeSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'

const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) {
  const [first] = Array.isArray(args[0]) ? args[0] : args
  const host = typeof first === 'object' ? first?.host ?? (first?.path ? null : 'localhost') : typeof args[1] === 'string' ? args[1] : 'localhost'
  if (host !== null && !/^(?:127\.\d+\.\d+\.\d+|localhost|::1)$/u.test(host)) throw new Error(`检查里不许连到这台机器以外：${host}`)
  return Reflect.apply(connect, this, args)
}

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
