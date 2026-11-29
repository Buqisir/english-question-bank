import { spawn } from 'node:child_process'
import { closeSync, constants, fstatSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { notebookError } from './store.mjs'

const playbackPath = 'listening/playback.mp3'
const maxSourceBytes = 64 * 1024 * 1024
const maxClipBytes = 4 * 1024 * 1024
const bitrate = 96_000
const maxClipSeconds = (maxClipBytes - 4096) * 8 / bitrate
const encoding = ['-ac', '1', '-ar', '44100', '-c:a', 'libmp3lame', '-b:a', String(bitrate), '-f', 'mp3']

export function sharedClip(item, descriptor) {
  if (!item.audio || descriptor?.relativePath !== playbackPath
    || !/^sha256:[a-f0-9]{64}$/.test(descriptor.sha256)
    || !Number.isSafeInteger(descriptor.byteLength) || descriptor.byteLength < 1
    || descriptor.byteLength > maxSourceBytes) return null
  const { startSeconds, endSeconds } = item.audio
  if (endSeconds - startSeconds > maxClipSeconds) return null
  const { paperId } = item.source
  const { versionName, sourceAssetVersion, publicationDigest } = item.publication
  const source = { paperId, versionName, sourceAssetVersion, publicationDigest }
  const { sha256: sourceSha256, byteLength } = descriptor
  const clipIdentity = digestJson({
    source, sourceSha256, byteLength, startSeconds, endSeconds,
    encoding, filter: 'atrim,asetpts/v1',
  }).slice('sha256:'.length)
  return { source, sourceSha256, byteLength, startSeconds, endSeconds, clipIdentity }
}

function audioUnavailable() {
  return notebookError(503, 'LISTENING_NOTEBOOK_AUDIO_UNAVAILABLE', '这段听力音频暂不可用，请稍后重试。')
}

function readBoundPlayback({ root, baseDir, byteLength, sourceSha256 }) {
  const relative = path.relative(root, baseDir)
  if (!relative || relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative)) {
    throw audioUnavailable()
  }
  const sealedDir = path.join(realpathSync(root), relative)
  const file = path.join(sealedDir, playbackPath)
  if (realpathSync(file) !== file) throw audioUnavailable()
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const opened = fstatSync(fd)
    if (!opened.isFile() || opened.size !== byteLength) throw audioUnavailable()
    const bytes = Buffer.allocUnsafe(byteLength)
    let offset = 0
    while (offset < byteLength) {
      const count = readSync(fd, bytes, offset, byteLength - offset)
      if (!count) throw audioUnavailable()
      offset += count
    }
    const named = statSync(file)
    if (realpathSync(file) !== file || named.dev !== opened.dev || named.ino !== opened.ino
      || fstatSync(fd).size !== byteLength || sha256(bytes) !== sourceSha256) throw audioUnavailable()
    return bytes
  } finally { closeSync(fd) }
}

async function encodeClip(clip, bytes, timeoutMs) {
  const directory = mkdtempSync(path.join(tmpdir(), 'eqb-notebook-clip-'))
  const staging = path.join(directory, 'staging.mp3')
  const ready = path.join(directory, 'ready.mp3')
  try {
    await new Promise((resolve, reject) => {
      const filter = `atrim=start=${clip.startSeconds.toFixed(9)}:end=${clip.endSeconds.toFixed(9)},asetpts=PTS-STARTPTS`
      const child = spawn('ffmpeg', [
        '-nostdin', '-loglevel', 'error', '-xerror', '-abort_on', 'empty_output', '-n',
        '-protocol_whitelist', 'pipe', '-f', 'mp3', '-i', 'pipe:0',
        '-vn', '-sn', '-dn', '-map', '0:a:0', '-map_metadata', '-1', '-map_chapters', '-1',
        '-af', filter, ...encoding, '-fs', String(maxClipBytes), staging,
      ], { shell: false, stdio: ['pipe', 'ignore', 'ignore'] })
      let failed = false
      const timer = setTimeout(() => {
        failed = true
        child.kill('SIGKILL')
      }, timeoutMs)
      child.on('error', () => { failed = true })
      child.stdin.on('error', error => { if (error.code !== 'EPIPE') failed = true })
      child.once('close', code => {
        clearTimeout(timer)
        if (failed || code !== 0) reject(audioUnavailable())
        else resolve()
      })
      child.stdin.end(bytes)
    })
    const { size } = statSync(staging)
    if (size === 0 || size >= maxClipBytes) throw audioUnavailable()
    renameSync(staging, ready)
    return readFileSync(ready)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

export function createSharedClipCache({ maxEntries = 16, maxConcurrent = 2, timeoutMs = 12_000 } = {}) {
  const cached = new Map()
  const pending = new Map()
  return {
    async get(clip) {
      const key = clip.clipIdentity
      const existing = cached.get(key)
      const running = pending.get(key)
      if (!existing && !running && pending.size >= maxConcurrent) throw audioUnavailable()
      let bytes
      try { bytes = readBoundPlayback(clip) }
      catch { throw audioUnavailable() }
      if (existing) {
        cached.delete(key)
        cached.set(key, existing)
        return existing
      }
      if (running) return running
      const generate = encodeClip(clip, bytes, timeoutMs).then(buffer => {
        cached.set(key, buffer)
        if (cached.size > maxEntries) cached.delete(cached.keys().next().value)
        return buffer
      }).catch(() => { throw audioUnavailable() }).finally(() => pending.delete(key))
      pending.set(key, generate)
      return generate
    },
  }
}
