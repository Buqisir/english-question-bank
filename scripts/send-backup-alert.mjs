#!/usr/bin/env node
// BUB-705: one phone note when the daily R2 backup fails. Called by scripts/backup-to-r2.sh on a
// failed real run with the app env file (node --env-file). ntfy only: a failed backup must not
// (`--large <GiB>`: the run goes on, but much more than usual has to be uploaded.)
// hold the uptime heartbeat red for a day. Text is reasons and counts, never a paper id or path.
import { alertTargetsFromEnv, createAlertDelivery } from '../server/monitoring/alertWatcher.mjs'

const targets = alertTargetsFromEnv(process.env)
if (!targets?.ntfyTopic) {
  console.error('NOTE: no ntfy topic in the app env file; the backup failure was not pushed to a phone')
  process.exit(0)
}
const at = new Date().toLocaleString('zh-CN', { timeZone: 'America/Los_Angeles', hour12: false })
const reasons = process.argv.slice(2)
const large = process.argv[2] === '--large'
const text = large ? `加州时间 ${at}，今天的异地备份要传 ${process.argv[3]} GB 以上，比平时多，会跑得久一些。备份照常继续，不用处理。`
  : [`加州时间 ${at}，今天的异地备份没有完整跑完，不要单独拿它恢复：`, ...(reasons.length ? reasons : ['中途退出，看备份日志']).map(reason => `• ${reason}`)].join('\n')
const sent = await createAlertDelivery({ ...targets, heartbeatUrl: '' }).notify({ title: large ? 'EQB 备份量偏大' : 'EQB 备份失败', text })
console.log(`==> Backup note ${sent ? 'sent' : 'could not be sent'}`)
