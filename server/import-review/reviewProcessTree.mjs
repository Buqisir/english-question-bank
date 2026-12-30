import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { promisify } from 'node:util'
import { readFile } from 'node:fs/promises'

const execute = promisify(execFile)
const terminated = new WeakMap()

async function processInventory() {
  const { stdout } = await execute('ps', ['-axo', 'pid=,ppid=,rss=,pgid=,stat='], { maxBuffer: 4 * 1024 ** 2 })
  return stdout.trim().split('\n').filter(Boolean).map(line => {
    const [pid, parent, rss, group, state] = line.trim().split(/\s+/)
    return { pid: Number(pid), parent: Number(parent), rss: Number(rss), group: Number(group), state }
  })
}

// Memory several processes map together (Node, Chromium) is split between them, so a sum counts it once.
// Linux only. A process gone meanwhile holds nothing; one that cannot be read counts at its resident size.
async function proportionalBytes({ pid, rss }) {
  try { return Number(/^Pss:\s+(\d+) kB$/mu.exec(await readFile(`/proc/${pid}/smaps_rollup`, 'utf8'))[1]) * 1024 }
  catch (error) { return process.platform === 'linux' && (error.code === 'ESRCH' || !existsSync(`/proc/${pid}`)) ? 0 : rss * 1024 }
}

// ps reports resident KiB on both Linux and macOS. Include every descendant,
// including external parsers, rather than measuring only the V8 child.
export async function readReviewProcessTree(pid, { sharedOnce = false } = {}) {
  const rows = await processInventory()
  const ids = new Set([pid])
  let changed = true
  while (changed) {
    changed = false
    for (const { pid: id, parent } of rows) if (ids.has(parent) && !ids.has(id)) {
      ids.add(id)
      changed = true
    }
  }
  const tree = rows.filter(row => ids.has(row.pid))
  const bytes = sharedOnce ? await Promise.all(tree.map(proportionalBytes)) : tree.map(row => row.rss * 1024)
  return { pids: [...ids], rssBytes: bytes.reduce((sum, value) => sum + value, 0) }
}

export function killReviewProcessTree(child, pids = []) {
  if (terminated.has(child)) return terminated.get(child)
  const kill = async (pid, group = false) => {
    try { process.kill(group ? -pid : pid, 'SIGKILL') }
    catch (error) {
      if (error.code === 'ESRCH') return
      if (error.code !== 'EPERM') throw error
      // Darwin returns EPERM for zombie-only groups before Node emits exit.
      // Never suppress a real permission failure against any live member.
      const targets = (await processInventory()).filter(row => group ? row.group === pid : row.pid === pid)
      if (targets.some(row => !row.state?.startsWith('Z'))) throw error
    }
  }
  const disposal = (async () => {
    // fork creates a dedicated POSIX process group. Include observed escaped
    // descendants as well, and share this disposal across competing callers.
    await kill(child.pid, true)
    for (const pid of [...pids].reverse()) await kill(pid)
  })()
  terminated.set(child, disposal)
  return disposal
}

let bootIdentity
export async function reviewProcessIdentity(pid = process.pid) {
  if (!bootIdentity) {
    bootIdentity = process.platform === 'linux'
      ? (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim()
      : (await execute('sysctl', ['-n', 'kern.boottime'])).stdout.trim()
  }
  try {
    let startId
    if (process.platform === 'linux') {
      const stat = await readFile(`/proc/${pid}/stat`, 'utf8')
      startId = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]
    } else {
      startId = (await execute('ps', ['-p', String(pid), '-o', 'lstart='])).stdout.trim()
    }
    if (!startId) return null
    return { bootId: bootIdentity, pid, startId }
  } catch (error) {
    // Linux /proc can open successfully, then report ESRCH on read if the
    // process exits between those operations. Other I/O failures stay fatal.
    if (error.code === 'ENOENT' || error.code === 1
      || (process.platform === 'linux' && error.code === 'ESRCH')) return null
    throw error
  }
}
export async function matchingReviewProcess(identity) {
  if (!identity) return 'unknown'
  // Health check D6: slot process evidence now survives a reboot. A process
  // recorded under another boot cannot be running, even if its PID was reused.
  // Linux boot IDs are exact; macOS kern.boottime text can shift, so stay conservative there.
  const self = process.platform === 'linux' ? await reviewProcessIdentity() : null
  if (self?.bootId && typeof identity.bootId === 'string' && identity.bootId && identity.bootId !== self.bootId) return 'dead'
  const current = await reviewProcessIdentity(identity.pid)
  if (!current) return 'dead'
  return current.bootId === identity.bootId && current.startId === identity.startId ? 'live' : 'different'
}
// Members of a recorded process's group; none when the record is from another
// boot (its group ended with that boot and the PID may now belong to anyone).
export async function recordedProcessGroupMembers(identity) {
  const self = process.platform === 'linux' ? await reviewProcessIdentity() : null
  if (self?.bootId && typeof identity?.bootId === 'string' && identity.bootId && identity.bootId !== self.bootId) return []
  return reviewProcessGroupMembers(identity.pid)
}
export async function reviewProcessGroupMembers(groupId) {
  return (await processInventory()).filter(row => row.group === groupId && !row.state?.startsWith('Z'))
}
// Live processes whose command line carries this exact operation ID. The promotion
// supervisor and executor both do, so this finds one that died or hung before its
// identity was recorded. Throws when the listing is incomplete: absence must be proven.
export async function reviewProcessesForOperation(operationId, { list = async () =>
  (await execute('ps', ['-axww', '-o', 'pid=,stat=,args='], { maxBuffer: 16 * 1024 ** 2 })).stdout } = {}) {
  if (!/^[a-f0-9-]{36}$/.test(operationId)) throw new Error('Invalid operation ID')
  const rows = (await list()).trim().split('\n').map(line => /^\s*(\d+)\s+(\S+)\s*(.*)$/.exec(line))
  if (rows.some(row => !row) || !rows.some(row => Number(row[1]) === process.pid)) {
    throw new Error('Incomplete process listing')
  }
  return rows.filter(([, , state, args]) => !state.startsWith('Z') && args.includes(operationId))
    .map(([, pid]) => Number(pid))
}
