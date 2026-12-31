// The import redraws every page of the two sources in each of its programs. The first drawing of a page is the real
// one; the same command on the same bytes afterwards gets that result from a file, which halves the time of a check.
import childProcess from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'

const isFile = value => value.startsWith('/') && existsSync(value) && statSync(value).isFile()

/** The file the command writes, or null when it answers on its output. undefined: not one of the repeated commands. */
function written(command, args) {
  const last = args.at(-1)
  if (command === 'pdftoppm') return args.length === 1 ? null : args.includes('-singlefile') && args.includes('-png') && last.startsWith('/') ? `${last}.png` : undefined
  if (command !== 'magick') return undefined
  if (args[0] === '-version' || args[0] === 'identify' || (args.length === 2 && last === 'rgba:-')) return null
  return args.includes('-crop') && last.startsWith('png32:/') ? last.slice('png32:'.length) : undefined
}

function rememberPages(folder) {
  mkdirSync(folder, { recursive: true })
  for (const name of ['execFileSync', 'spawnSync']) {
    const real = childProcess[name]
    childProcess[name] = (command, args, options) => {
      const output = Array.isArray(args) ? written(command, args) : undefined
      if (output === undefined) return real(command, args, options)
      const key = createHash('sha256').update(JSON.stringify([name, options?.encoding ?? null, options?.input ? createHash('sha256').update(options.input).digest('hex') : null, command, ...args.map((arg, index) => (index === args.length - 1 && output ? '' : isFile(arg) ? createHash('sha256').update(readFileSync(arg)).digest('hex') : arg))])).digest('hex')
      const kept = path.join(folder, key)
      if (existsSync(kept)) {
        const bytes = readFileSync(kept)
        if (output) { writeFileSync(output, bytes); return options?.encoding ? '' : Buffer.alloc(0) }
        if (name === 'spawnSync') return { status: 0, stdout: bytes.toString(), stderr: '' }
        return options?.encoding ? bytes.toString(options.encoding) : bytes
      }
      const result = real(command, args, options)
      if (name === 'spawnSync' && result.status !== 0) return result
      const bytes = output ? readFileSync(output) : name === 'spawnSync' ? `${result.stdout}${result.stderr}` : result
      writeFileSync(`${kept}.${process.pid}`, bytes)
      renameSync(`${kept}.${process.pid}`, kept)
      return result
    }
  }
  syncBuiltinESMExports()
}
rememberPages(process.env.EQB_IMPORT_WHOLE_PAGES)
