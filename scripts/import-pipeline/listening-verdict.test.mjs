import assert from 'node:assert/strict'
import test from 'node:test'
import { listeningVerdict } from './fast-import.mjs'

test('the report shows the Agent verdict beside the rule count (BUB-667)', () => {
  const groups = decisions => decisions.map(decision => ({ decision }))
  assert.equal(listeningVerdict({ groups: 10, usable: 10 }, { method: 'listening_segment_rule', groups: groups(Array(10).fill('usable')) }), '10 组中 10 组 usable')
  assert.equal(listeningVerdict({ groups: 10, usable: 8 }, { method: 'agent_asr_comparison', groups: groups(Array(10).fill('usable')) }),
    '规则判 10 组中 8 组 usable；Agent 对照两个识别引擎和实测能量复核后，10 组中 10 组 usable')
})
