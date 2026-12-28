// Loaded into every Node process of the import (NODE_OPTIONS). It keeps them on this machine and puts stand-ins
// in place of the browser and the embedding model.
import { appendFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import net from 'node:net'
import './pages.mjs'

const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) {
  const [first] = Array.isArray(args[0]) ? args[0] : args
  const host = typeof first === 'object' ? first?.host ?? (first?.path ? null : 'localhost') : typeof args[1] === 'string' ? args[1] : 'localhost'
  if (host !== null && !/^(?:127\.\d+\.\d+\.\d+|localhost|::1)$/u.test(host)) {
    appendFileSync(process.env.EQB_IMPORT_WHOLE_NETWORK_LOG, `${host} ${process.argv.slice(1, 4).join(' ')}\n`)
    throw new Error(`检查里不许连到这台机器以外：${host}`)
  }
  return Reflect.apply(connect, this, args)
}

// The public site (`shop.goPublic`) has an address of its own, so the import takes it for the real one; this machine answers it.
const { EQB_IMPORT_WHOLE_PUBLIC_SITE: publicSite, EQB_IMPORT_WHOLE_PUBLIC_AT: answeredAt } = process.env
const { fetch } = globalThis
if (publicSite) globalThis.fetch = (address, options) => fetch(String(address).startsWith(`${publicSite}/`) ? String(address).replace(publicSite, answeredAt) : address, options)

// What draws needs a browser and what compares meanings a model; every program that calls them is the real one.
const drawing = new URL('drawing.mjs', import.meta.url).href
const replaced = [[/^playwright-core$/u, /./u, new URL('browser.mjs', import.meta.url).href],
  [/^@huggingface\/transformers$/u, /./u, new URL('model.mjs', import.meta.url).href],
  [/\/(?:reviewPagination|companionAnalysisRenderer)\.mjs$/u, /\/scripts\/import-pipeline\/(?:review|freeze-products)\.mjs$/u, drawing]]
registerHooks({ resolve(specifier, context, next) {
  const found = replaced.find(([name, from]) => name.test(specifier) && from.test(context.parentURL ?? ''))
  return found ? { url: found[2], format: 'module', shortCircuit: true } : next(specifier, context)
} })
