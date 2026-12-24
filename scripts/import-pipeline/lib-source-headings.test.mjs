import { deepEqual, equal } from 'node:assert/strict'
import { test } from 'node:test'
import { markSourceHeadings } from './lib-source-headings.mjs'

const line = (text, role) => ({ kind: 'paragraph', ...(role && { role }), content: [{ kind: 'text', text }] })
const paper = () => ({ groups: [
  { family: 'reading', blocks: [{ kind: 'figure' }, line('Volunteer Programs', 'body'), line('What to do'), line('Volunteer Programs')] },
  { family: 'seven-choices', blocks: [line('Set Your Goals'), { kind: 'paragraph', content: [{ kind: 'blank_ref', blankId: 'blank:p:39' }] }] },
  { family: 'application-writing', blocks: [line('My Plan')] },
] })
const roles = source => source.groups.map(group => group.blocks.map(block => block.role))

test('a flagged title marks only the first paragraph of a passage; subtitles work as before', () => {
  const source = paper()
  const { edits, missing } = markSourceHeadings(source, [
    { titles: [{ page: 'p1', text: ' Volunteer Programs ' }, { page: 'p2', text: 'Set Your Goals' }] },
    { subtitles: [{ page: 'p1', text: 'What to do' }, { page: 'p2', text: '__39__' }] },
  ])
  deepEqual(missing, [])
  deepEqual(roles(source), [[undefined, 'title', 'subtitle', undefined], ['title', 'subtitle'], [undefined]])
  deepEqual(edits.map(({ target, change }) => `${target} ${change}`), ['/groups/0/blocks/2 role body→subtitle', '/groups/1/blocks/1 role body→subtitle',
    '/groups/0/blocks/1 role body→title', '/groups/1/blocks/0 role body→title'])
  // 重跑不再改第二遍。
  equal(markSourceHeadings(source, [{ titles: [{ text: 'Set Your Goals' }] }]).edits.length, 0)
})

test('copying a line from a stop works though the paper has two spaces in it', () => {
  const source = { groups: [{ family: 'reading', blocks: [line('Win  Theatre\u00a0Tokens', 'body')] }] }
  deepEqual(markSourceHeadings(source, [{ titles: [{ text: 'Win Theatre Tokens' }] }]).missing, [])
  equal(source.groups[0].blocks[0].role, 'title')
})

test('a title that is not the first paragraph, is worded differently or belongs to a writing task is handed back', () => {
  const source = paper()
  const { edits, missing } = markSourceHeadings(source, [{ titles: [{ text: 'What to do' }, { text: 'Set your goals' }, { text: 'My Plan' }], subtitles: [{ text: 'Nowhere' }] }])
  deepEqual(edits, [])
  equal(missing.length, 4)
  deepEqual(source, paper())
})
