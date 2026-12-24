import { deepStrictEqual, equal, match } from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { planHeadingRole } from './lib-heading-role.mjs'
import { classifyFindings, markHeadings } from './repair-from-walk.mjs'

const line = (blockId, text, role = 'body') => ({ blockId, kind: 'paragraph', role, content: [{ kind: 'text', text }] })
const paper = (blocks, family = 'reading') => ({ groups: [{ groupId: 'g:other', family: 'reading', blocks: [line('o1', 'Other')] }, { groupId: 'g:a', family, blocks }] })
const passage = () => paper([line('b1', 'Win Theatre  Tokens'), line('b2', 'The Hall'), line('b3', 'A long paragraph.'), line('c1', 'Joined at import')])
const finding = (text, role, more = {}) => ({ key: text, ruleId: 'S9.heading-role', route: 'repair', detail: { groupId: 'g:a', text, role, reason: '原卷第 2 页加粗居中', ...more } })
const refused = (materialization, wanted, joined) => planHeadingRole({ materialization, joined }, wanted).reason

test('only the role of the named line changes', () => {
  const sources = passage()
  const planned = planHeadingRole({ materialization: sources }, finding('Win Theatre Tokens', 'title'))
  deepStrictEqual([planned.target, planned.change, planned.blockId], ['/groups/1/blocks/0/role', 'body→title', 'b1'])
  planned.materialization.groups[1].blocks[0].role = 'body'
  deepStrictEqual([planned.materialization, sources], [passage(), passage()])
  equal(planHeadingRole({ materialization: passage() }, finding('The Hall', 'subtitle')).change, 'body→subtitle')
  equal(planHeadingRole({ materialization: paper([line('b1', 'Tokens', 'subtitle'), line('b2', 'Body')]) }, finding('Tokens', 'title')).change, 'subtitle→title')
})

test('a line that cannot be told, or that may not be a head, is refused', () => {
  match(refused(passage(), finding('The Hall', 'title')), /第一段/u)
  match(refused(paper([line('b1', 'One'), line('b2', 'Two', 'title')]), finding('One', 'title')), /已经有篇名/u)
  match(refused(paper([line('b1', 'One'), line('b2', 'One')]), finding('One', 'subtitle')), /定不了/u)
  match(refused(passage(), finding('The hall', 'subtitle')), /没有这一行/u)
  match(refused(passage(), finding('The Hall', 'body')), /要写/u)
  match(refused(passage(), finding('The Hall', 'subtitle', { reason: ' ' })), /要写/u)
  match(refused(passage(), finding('The Hall', 'subtitle', { groupId: 'g:none' })), /没有这个题组/u)
  for (const family of ['application-writing', 'grammar-fill', 'cloze']) match(refused(paper([line('b1', 'Notice')], family), finding('Notice', 'title')), /显示不出来/u)
  match(refused(paper([line('b1', 'One', 'title')]), finding('One', 'title')), /已经是/u)
  match(refused(passage(), finding('The Hall', 'subtitle'), new Set(['b2'])), /合成一段/u)
  match(refused(paper([line('b1', 'One'), line('b2', 'Two')]), finding('Two', 'subtitle')), /最后一段/u)
})

test('a paper without an OCR confirmation is passed over, and the other findings go on', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'eqb-heading-role-'))
  try {
    const fixed = [], skipped = []
    deepStrictEqual(markHeadings({ bundle: directory, plan: classifyFindings({ findings: [finding('The Hall', 'subtitle')] }), fixed, skipped }), [])
    deepStrictEqual([fixed, skipped.map(({ key }) => key)], [[], ['The Hall']])
    match(skipped[0].reason, /没有封存 OCR 确认稿/u)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('the paper keeps its bindings, and a head loses its gist', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'eqb-heading-role-'))
  try {
    mkdirSync(path.join(directory, 'materialization'))
    const at = file => path.join(directory, file)
    const read = file => JSON.parse(readFileSync(at(file), 'utf8'))
    const materializationFile = 'materialization/nck1-source-materialization-v1.json'
    const gist = paragraphId => ({ paragraphId, summary: '段意' })
    for (const [file, value] of [[materializationFile, { ...passage(), paragraphJoins: [{ fragments: [{ blockId: 'c1' }, { blockId: 'c2' }] }] }], ['materialization/nck1-ocr-source-confirmation-v1.json', { documents: [] }],
      ['spelling-review-v1.json', { targets: [] }], ['writing-givens-review-v1.json', { groups: ['kept'], materializationSha256: 'old' }],
      ['paragraph-join-review-v1.json', { joins: [{ fragments: [{ blockId: 'b3' }, { blockId: 'b4' }] }], materializationSha256: 'old' }],
      ['paragraph-summaries-v1.json', { groups: [{ groupId: 'g:other', paragraphs: [gist('o1')] }, { groupId: 'g:a', paragraphs: ['b1', 'b2', 'b3'].map(gist) }] }]]) {
      writeFileSync(at(file), JSON.stringify(value))
    }
    const plan = classifyFindings({ findings: [finding('Win Theatre Tokens', 'title'), finding('The Hall', 'subtitle'), finding('A long paragraph.', 'subtitle'), finding('Joined at import', 'subtitle')] })
    const fixed = [], skipped = []
    const marked = markHeadings({ bundle: directory, plan, fixed, skipped })
    deepStrictEqual(fixed, ['Win Theatre Tokens', 'The Hall'])
    deepStrictEqual(skipped.map(({ key }) => key), ['A long paragraph.', 'Joined at import'])
    deepStrictEqual(marked.map(({ targets }) => targets), [['/groups/1/blocks/0/role'], ['/groups/1/blocks/1/role']])
    deepStrictEqual(read(materializationFile).groups[1].blocks.map(({ role }) => role), ['title', 'subtitle', 'body', 'body'])
    deepStrictEqual(read('paragraph-summaries-v1.json').groups.map(group => group.paragraphs.map(({ paragraphId }) => paragraphId)), [['o1'], ['b3']])
    const now = sha256(readFileSync(at(materializationFile)))
    for (const file of ['spelling-review-v1.json', 'writing-givens-review-v1.json', 'paragraph-join-review-v1.json']) equal(read(file).materializationSha256, now)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
