#!/usr/bin/env node
// ADR-0030 Owner CLI: hand out, take back and list account grants by hand.
// Until payments and redemption codes exist, this is the only way to write
// account_grants. The table is append-only: renewing is a new row, cancelling
// is a `withdraw` row that names the row it cancels. Run on the server, like
// scripts/create-user.mjs.
//
// Usage:
//   Times need a zone: 2027-01-01T00:00-08:00 (California) or ...Z.
//   node scripts/grant-account.mjs --username W --pack PACK
//     [--from ISO] [--until ISO | --days N] [--source SRC] [--ref EXTERNAL] [--by NAME] [--note TEXT]
//     Gives a capability pack (free_student, student_plus, teacher, teacher_plus, internal).
//   node scripts/grant-account.mjs --username W --capability KEY [same options]
//     Gives one capability, e.g. share.link.
//   node scripts/grant-account.mjs --username W --deny KEY [same options]
//     Takes one capability away while the row is active. Locked capabilities
//     (bank.read, bank.answers, space.use, community.report) cannot be taken away.
//   node scripts/grant-account.mjs --username W --withdraw GRANT_ID [--by NAME] [--note TEXT]
//     Cancels an earlier pack/capability/deny row of the same account from now on.
//   node scripts/grant-account.mjs --username W --list
//     Prints the account's grant rows and the capabilities it has right now.
//
// --source defaults to manual. Sources: manual, trial, gift, subscription, school,
// public_good, code. No end time means long-term.
import {
  CAPABILITY_KEYS,
  GRANT_SOURCES,
  LOCKED_CAPABILITY_KEYS,
  PACK_KEYS,
} from '../shared/capabilities/capabilities.mjs'
import {
  appendAccountGrant,
  findUserByUsername,
  listAccountGrants,
  readAccountAccess,
} from '../server/auth/auth.mjs'
import { openUserDatabase } from '../server/api.mjs'
import { readEffectivePacks } from '../server/capabilities/packAdjustmentStore.mjs'

const MS_PER_DAY = 24 * 60 * 60 * 1000

function fail(message) {
  console.error(`\n[grant-account] FAILED: ${message}`)
  process.exitCode = 1
}

const VALUE_FLAGS = {
  '--username': 'username',
  '--pack': 'pack',
  '--capability': 'capability',
  '--deny': 'deny',
  '--withdraw': 'withdraw',
  '--from': 'from',
  '--until': 'until',
  '--days': 'days',
  '--source': 'source',
  '--ref': 'ref',
  '--by': 'by',
  '--note': 'note',
}

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token === '--list') {
      args.list = true
      continue
    }
    const key = VALUE_FLAGS[token]
    if (!key) throw new Error(`unknown argument: ${token}`)
    const value = argv[++i]
    if (value === undefined || value.startsWith('--')) throw new Error(`${token} needs a value`)
    args[key] = value
  }
  return args
}

function chooseAction(args) {
  const actions = [
    args.pack !== undefined && { kind: 'pack', target: args.pack },
    args.capability !== undefined && { kind: 'capability', target: args.capability },
    args.deny !== undefined && { kind: 'deny', target: args.deny },
    args.withdraw !== undefined && { kind: 'withdraw', target: args.withdraw },
    args.list && { kind: 'list' },
  ].filter(Boolean)
  if (actions.length !== 1) {
    throw new Error('give exactly one of --pack, --capability, --deny, --withdraw, --list')
  }
  return actions[0]
}

// A bare date or a time without a zone would be read in the server's zone (or as
// UTC midnight), which is never what the Owner in California means. Require one.
const ZONED_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/

function resolveWindow(args) {
  if (args.until !== undefined && args.days !== undefined) throw new Error('use only one of --until or --days')
  for (const [flag, value] of [['--from', args.from], ['--until', args.until]]) {
    if (value !== undefined && !ZONED_TIME.test(value)) {
      throw new Error(`${flag} needs a time with its zone, e.g. 2027-01-01T00:00-08:00 (California) or ...Z`)
    }
  }
  const startsAt = args.from ?? null
  let endsAt = args.until ?? null
  if (args.days !== undefined) {
    const days = Number(args.days)
    if (!Number.isInteger(days) || days < 1) throw new Error('--days must be a whole number of at least 1')
    const startMs = startsAt ? Date.parse(startsAt) : Date.now()
    if (!Number.isFinite(startMs)) throw new Error(`--from is not a valid time: ${startsAt}`)
    endsAt = new Date(startMs + days * MS_PER_DAY).toISOString()
  }
  return { startsAt, endsAt }
}

function printAccount(db, user) {
  const grants = listAccountGrants(db, user.id)
  console.log(`Account ${user.username}: role ${user.role}, kind ${user.account_kind}, type ${user.account_type}`)
  if (grants.length === 0) console.log('  (no grant rows)')
  for (const row of grants) {
    const window = `${row.starts_at} → ${row.ends_at ?? 'long-term'}`
    const ref = row.external_ref ? ` ref ${row.external_ref}` : ''
    const note = row.note ? ` "${row.note}"` : ''
    console.log(`  ${row.id}  ${row.kind} ${row.target}  ${window}  ${row.source} by ${row.granted_by}${ref}${note}`)
  }
  // 带上 Owner 在管理台能力表里的调整，和线上每次请求算的一样。
  const access = readAccountAccess(db, {
    userId: user.id, role: user.role, accountKind: user.account_kind, accountType: user.account_type,
  }, { packs: readEffectivePacks(db) })
  console.log(`Capabilities now (${access.capabilities.length}): ${access.capabilities.join(', ') || '(none)'}`)
  const limits = Object.entries(access.limits).map(([key, value]) => `${key}=${value ?? 'unlimited'}`)
  console.log(`Limits now: ${limits.join(', ') || '(none)'}`)
}

function main() {
  let args
  let action
  try {
    args = parseArgs(process.argv.slice(2))
    action = chooseAction(args)
  } catch (error) {
    fail(error.message)
    return
  }
  if (!args.username || !args.username.trim()) {
    fail('--username is required')
    return
  }
  if (action.kind === 'pack' && !PACK_KEYS.includes(action.target)) {
    fail(`unknown pack: ${action.target} (expected ${PACK_KEYS.join(', ')})`)
    return
  }
  if ((action.kind === 'capability' || action.kind === 'deny') && !CAPABILITY_KEYS.includes(action.target)) {
    fail(`unknown capability: ${action.target}`)
    return
  }
  if (action.kind === 'deny' && LOCKED_CAPABILITY_KEYS.includes(action.target)) {
    fail(`${action.target} is a locked capability and cannot be taken away (disable the account instead)`)
    return
  }
  const source = args.source ?? 'manual'
  if (!Object.hasOwn(GRANT_SOURCES, source)) {
    fail(`unknown source: ${source} (expected ${Object.keys(GRANT_SOURCES).join(', ')})`)
    return
  }

  let window
  try {
    window = action.kind === 'withdraw' || action.kind === 'list' ? { startsAt: null, endsAt: null } : resolveWindow(args)
  } catch (error) {
    fail(error.message)
    return
  }

  // The running service writes this database too; wait for its lock instead of failing.
  const db = openUserDatabase({ readOnly: false, busyTimeoutMs: 5000 })
  try {
    const user = findUserByUsername(db, args.username)
    if (!user) {
      fail(`no such user: ${args.username}`)
      return
    }
    if (action.kind === 'list') {
      printAccount(db, user)
      return
    }
    if (user.account_kind === 'import_agent') {
      fail('import_agent accounts have no product capabilities; grants would have no effect')
      return
    }
    const id = appendAccountGrant(db, {
      userId: user.id,
      kind: action.kind,
      target: action.target,
      startsAt: window.startsAt,
      endsAt: window.endsAt,
      source,
      externalRef: args.ref ?? null,
      grantedBy: args.by || 'owner-cli',
      note: args.note || '',
    })
    console.log(`Step: recorded ${action.kind} ${action.target} for ${user.username} as ${id}.`)
    printAccount(db, user)
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error))
  } finally {
    db.close()
  }
}

main()
