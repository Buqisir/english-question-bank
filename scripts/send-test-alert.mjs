#!/usr/bin/env node
// 体检 B2 drill (2026-12-09): send one test alert through the same delivery the
// alert watcher uses, then the recovery note and a green heartbeat ping, so the
// Owner can confirm the phone (ntfy) and mail (Better Stack) really ring.
// It creates no fault and touches no data.
//
// On the host, as the eqb user:
//   node --env-file=/opt/eqb/shared/.env scripts/send-test-alert.mjs
// Options: --no-recover  leave the Better Stack incident open (close it with a later run).

import { alertTargetsFromEnv, createAlertDelivery } from '../server/monitoring/alertWatcher.mjs'

const targets = alertTargetsFromEnv(process.env)
if (!targets) {
  console.error('EQB_ALERT_HEARTBEAT_URL / EQB_ALERT_NTFY_TOPIC not set')
  process.exit(2)
}
const delivery = createAlertDelivery(targets)
const at = new Date().toLocaleString('zh-CN', { timeZone: 'America/Los_Angeles', hour12: false })
const sent = await delivery.fail({ title: 'EQB 告警演练', text: `这是一条测试告警（加州时间 ${at}），不是真故障。`, urgent: false })
console.log(JSON.stringify({ step: 'fail', heartbeat: targets.heartbeatUrl ? sent.heartbeat : 'not-set', ntfy: targets.ntfyTopic ? sent.ntfy : 'not-set' }))
if (!process.argv.includes('--no-recover')) {
  await new Promise(resolve => setTimeout(resolve, 5_000))
  const recovered = targets.ntfyTopic ? await delivery.recovered({ title: 'EQB 告警演练结束', text: '测试告警已恢复。' }) : 'not-set'
  const ok = targets.heartbeatUrl ? await delivery.ok() : 'not-set'
  console.log(JSON.stringify({ step: 'recover', heartbeat: ok, ntfy: recovered }))
}
