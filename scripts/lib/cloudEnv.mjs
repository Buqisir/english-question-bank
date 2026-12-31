import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

// In cloud sessions .agents/hide-env.sh moves the secrets out of the environment into files, so
// that no command can print them into the transcript (BUB-661). Elsewhere they are plain variables.
export function cloudSecret(name) {
  if (process.env[name]) return process.env[name]
  try {
    return readFileSync(path.join(homedir(), '.config/eqb-secrets', name), 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return ''
    throw error
  }
}
