// BUB-527: versions of one paper share identical large files on disk.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { replaceFileSync, replaceTreeSync } from '../../scripts/lib/replaceFile.mjs'
import { createVersionFileSharing, SHARED_FILE_MIN_BYTES } from './sharedVersionFiles.mjs'

const audio = randomBytes(SHARED_FILE_MIN_BYTES)
const name = 'listening/playback.mp3'

function versions(context, contents) {
  const root = mkdtempSync(path.join(tmpdir(), 'eqb-shared-version-'))
  context.after(() => rmSync(root, { recursive: true, force: true }))
  const versionsDir = path.join(root, 'versions')
  for (const [version, bytes] of Object.entries(contents)) {
    const file = path.join(versionsDir, version, name)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, bytes)
    utimesSync(file, 1_700_000_000, 1_700_000_000)
  }
  const target = path.join(versionsDir, '.tmp-next', name)
  mkdirSync(path.dirname(target), { recursive: true })
  return { versionsDir, target, at: version => path.join(versionsDir, version, name) }
}

test('an identical large file becomes one more read-only name of the newest earlier version', context => {
  const { versionsDir, target, at } = versions(context, { v1: audio, v2: audio })
  assert.equal(createVersionFileSharing({ versionsDir, version: 3, env: {} })(name, target, audio), true)
  assert.equal(statSync(target).ino, statSync(at('v2')).ino)
  assert.notEqual(statSync(target).ino, statSync(at('v1')).ino)
  assert.equal(statSync(target).mode & 0o777, 0o400)
  assert.equal(statSync(target).mtimeMs, 1_700_000_000_000)
  rmSync(path.join(versionsDir, 'v2'), { recursive: true })
  assert(readFileSync(target).equals(audio), 'pruning an earlier version keeps the bytes')
})

test('content that came back is taken from the version before the last one', context => {
  const { versionsDir, target, at } = versions(context, { v8: audio, v9: audio, v10: randomBytes(audio.length) })
  assert.equal(createVersionFileSharing({ versionsDir, version: 11, env: {} })(name, target, audio), true)
  assert.equal(statSync(target).ino, statSync(at('v9')).ino, 'versions are ordered by number, not by name')
})

test('anything not identical, not safe or not a finished earlier version is left to the caller', context => {
  const different = Buffer.from(audio)
  different[different.length - 1] ^= 1
  const refused = (contents, { version = 2, env = {}, bytes = audio, prepare, link } = {}) => {
    const fixture = versions(context, contents)
    prepare?.(fixture)
    assert.equal(createVersionFileSharing({ versionsDir: fixture.versionsDir, version, env, link })(name, fixture.target, bytes), false)
    assert.equal(existsSync(fixture.target), false)
  }
  refused({ v1: different })
  refused({ v1: audio.subarray(1) }, { bytes: audio.subarray(1) }) // below the size limit
  refused({ v2: audio, v3: audio }) // not earlier
  refused({ '.tmp-v1-x': audio })
  refused({})
  refused({ v1: audio }, { env: { EQB_SHARE_VERSION_FILES: '0' } })
  refused({ v1: audio }, { link() { throw Object.assign(new Error('too many links'), { code: 'EMLINK' }) } })
  // The name was replaced between the comparison and the link.
  refused({ v1: audio }, { link: (_source, target) => writeFileSync(target, different) })
  refused({ v1: audio }, { prepare({ at }) {
    writeFileSync(`${at('v1')}.real`, audio)
    rmSync(at('v1'))
    symlinkSync(`${at('v1')}.real`, at('v1'))
  } })
})

test('a file already shared and read-only is shared again', context => {
  const { versionsDir, target, at } = versions(context, { v1: audio })
  chmodSync(at('v1'), 0o400)
  assert.equal(createVersionFileSharing({ versionsDir, version: 2, env: {} })(name, target, audio), true)
  assert.equal(statSync(target).nlink, 2)
})

test('scripts that rewrite a published file leave the other versions alone', context => {
  const { versionsDir, target, at } = versions(context, { v1: audio })
  createVersionFileSharing({ versionsDir, version: 2, env: {} })(name, target, audio)
  replaceFileSync(target, 'new')
  assert.equal(readFileSync(target, 'utf8'), 'new')
  assert(readFileSync(at('v1')).equals(audio))
  const [source, copy] = [path.join(versionsDir, 'v1'), path.join(versionsDir, '.tmp-next')]
  mkdirSync(path.join(copy, 'figures'))
  replaceTreeSync(source, copy)
  assert(readFileSync(target).equals(audio))
  assert.notEqual(statSync(target).ino, statSync(at('v1')).ino)
  assert.deepEqual(readdirSync(path.dirname(target)), ['playback.mp3'], 'no temporary file is left')
  assert(existsSync(path.join(copy, 'figures')), 'what only the destination has stays')
})
