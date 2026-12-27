import { readFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'

// BUB-712: whether a slow synchronous read met a page cache under pressure. The figures are the whole service's
// cgroup (the group with memory.high), not this process's. They are read only when a slow segment is logged, so
// there is no reading from just before it: each line carries the change since the newest reading taken before the
// segment began, and how long ago that was. The segment's own page faults and disk reads are exact and logged beside.
const KEPT = 8
const readings = [] // newest last

function serviceGroupDir() {
  const own = /^0::(\/.*)$/m.exec(readFileSync('/proc/self/cgroup', 'utf8'))?.[1]
  if (!own) return null
  return `/sys/fs/cgroup${/^.*?\.service(?=\/|$)/.exec(own)?.[0] ?? own}`
}

export function parseMemoryFiles({ stat = '', events = '', io = '' }) {
  const field = (text, name) => {
    const value = new RegExp(`^${name} (\\d+)$`, 'm').exec(text)?.[1]
    return value === undefined ? null : Number(value)
  }
  const pressure = kind => new RegExp(`^${kind} avg10=([\\d.]+) .*total=(\\d+)$`, 'm').exec(io)
  const [some, full] = [pressure('some'), pressure('full')]
  return {
    fileBytes: field(stat, 'file'), refaultFile: field(stat, 'workingset_refault_file'), majorFaults: field(stat, 'pgmajfault'),
    high: field(events, 'high'), ioSomeUs: some ? Number(some[2]) : null, ioFullUs: full ? Number(full[2]) : null,
    ioSomeAvg10: some ? Number(some[1]) : null,
  }
}

function readNow() {
  try {
    const dir = serviceGroupDir()
    if (!dir) return null
    const read = name => { try { return readFileSync(`${dir}/${name}`, 'utf8') } catch { return '' } }
    const stat = read('memory.stat')
    if (!stat) return null
    return { at: performance.now(), ...parseMemoryFiles({ stat, events: read('memory.events'), io: read('io.pressure') }) }
  } catch { return null }
}

export function pressureBetween(before, after) {
  const change = (name, scale = 1) => before && before[name] !== null && after[name] !== null ? Math.round((after[name] - before[name]) / scale) : null
  return {
    fileMb: after.fileBytes === null ? null : Math.round(after.fileBytes / 1024 ** 2), ioSomeAvg10: after.ioSomeAvg10,
    sinceMs: before ? Math.round(after.at - before.at) : null,
    refaultFile: change('refaultFile'), majorFaults: change('majorFaults'), high: change('high'),
    ioSomeMs: change('ioSomeUs', 1000), ioFullMs: change('ioFullUs', 1000),
  }
}

/** Takes a reading; returns the change since the newest one before `startedAt`, or null off Linux / cgroup v2. Never throws. */
export function memoryPressureSince(startedAt = performance.now()) {
  const after = readNow()
  if (!after) return null
  const before = readings.findLast(reading => reading.at <= startedAt) ?? null
  readings.push(after)
  if (readings.length > KEPT) readings.shift()
  return pressureBetween(before, after)
}
