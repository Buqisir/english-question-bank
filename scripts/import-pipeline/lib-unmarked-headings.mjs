// Lines of a passage that look like its title or a section head while nobody has said what they are
// (BUB-640). The lecture places, the PDF heads and the paragraph counts all read the marked roles, so a
// missed mark prints a title as body text and lets the lecture guess heads from the line's shape.
// This only asks: the proofreader answers against the original page in source-flags, with `titles` or
// `subtitles` (it is one) or `notHeadings` (it is not, and why). Nothing is marked from a guess.
import { isTableCell, passagePlace, startsLowerCase } from '../../shared/analysis/readingProse.mjs'

const array = value => Array.isArray(value) ? value : []
// Only these passages print their heads: the roles of a cloze or grammar passage never reach the page.
export const TITLED_FAMILIES = new Set(['reading', 'seven-choices'])
const MAX_WORDS = 20
const isGuess = place => place === '标题' || place === '小标题'
export const squash = value => String(value ?? '').replace(/\s+/gu, ' ').trim()

export const blockText = block => squash(array(block?.content).map(item => item.kind === 'blank_ref'
  ? `__${String(item.blankId).split(':').at(-1)}__` : item.text || '').join(''))

const pageOf = block => block?.source?.region ? `${block.source.documentId}:${block.source.page}` : null

// Printed alone in the middle of its column: indented as far on the left as on the right. The column is
// the width of the passage's full lines around it, so a page of two columns counts by the column.
export function isCentred(block, blocks) {
  const page = pageOf(block)
  if (!page) return false
  const { x, width } = block.source.region
  const right = x + width
  const lines = blocks.filter(other => other !== block && pageOf(other)).map(other => other.source.region)
    .map(region => ({ left: region.x, right: region.x + region.width }))
    .filter(line => line.right - line.left > 0.3 && line.left - 0.015 <= x && right <= line.right + 0.015)
  if (!lines.length) return false
  const columnLeft = Math.min(...lines.map(line => line.left))
  const columnRight = Math.max(...lines.map(line => line.right))
  const column = columnRight - columnLeft
  const [before, after] = [(x - columnLeft) / column, (columnRight - right) / column]
  return before > 0.08 && Math.abs(before - after) < 0.08
}

function passages(materialization, families = TITLED_FAMILIES) {
  return array(materialization?.groups)
    .filter(group => families.has(group.family))
    .map(group => {
      const blocks = array(group.blocks).filter(block => block.kind === 'paragraph')
      const places = role => {
        const passage = { passage: { paragraphs: blocks.map(block => ({ paragraphId: block.blockId, role: role(block), text: blockText(block) })) } }
        return block => passagePlace(passage, block.blockId)
      }
      // The rest of a sentence cut by a line or page break is no head, however short.
      const open = blocks.filter(block => {
        const text = blockText(block)
        return (!block.role || block.role === 'body') && text && !isTableCell(block.blockId) && !startsLowerCase(text) && !/[,，]$/u.test(text)
      })
      return { group, blocks, open, places }
    })
}

const lineOf = (group, block, blocks) => ({ groupId: group.groupId, blockId: block.blockId, page: block.source?.page ?? null,
  text: blockText(block), place: block === blocks[0] ? '篇名' : '小标题' })

// [{ groupId, blockId, page, text, place, centred }]; `place` is what the line looks like.
export function headingLikeLines(materialization, families = TITLED_FAMILIES) {
  return passages(materialization, families).flatMap(({ group, blocks, open, places }) => {
    const place = places(block => block.role)
    return open.flatMap(block => {
      const words = blockText(block).split(' ').length
      const centred = words <= MAX_WORDS && isCentred(block, blocks)
      // "Is Conservation volunteer work in Peru right for me?" alone above the passage, at the left.
      const question = block === blocks[0] && words <= 12 && /[?!？！]["”’]?$/u.test(blockText(block))
      return centred || question || isGuess(place(block)) ? [{ ...lineOf(group, block, blocks), centred }] : []
    })
  })
}

// In a passage whose heads are marked, the other short lines at the left are nearly always addresses,
// dates and prices (55 published papers, 167 lines), so these are only shown, never a stop.
export function shortLinesToGlanceAt(materialization, flags) {
  const answered = notHeadings(flags)
  const asked = new Set(headingLikeLines(materialization).map(line => line.blockId))
  return passages(materialization).filter(({ blocks }) => blocks.some(block => block.role === 'subtitle'))
    .flatMap(({ group, blocks, open, places }) => {
      const place = places(() => 'body')
      return open.filter(block => !asked.has(block.blockId) && !answered.has(blockText(block)) && isGuess(place(block)))
        .map(block => lineOf(group, block, blocks))
    })
}

// "Eat healthy, exercise, and get enough rest." above its own paragraph, and at least one more like it in
// the passage. Advice and signatures look the same, so these are shown too, never a stop.
export function sentenceHeadsToGlanceAt(materialization, flags) {
  const answered = notHeadings(flags)
  const count = block => blockText(block).split(' ').length
  return passages(materialization).flatMap(({ group, blocks, open }) => {
    const heads = open.filter(block => {
      const index = blocks.indexOf(block)
      const before = blocks[index - 1]
      return /^(?:__\d+__|[A-Z]).*\.$/u.test(blockText(block)) && count(block) <= 12
        && blocks[index + 1] && count(blocks[index + 1]) > count(block) + 4
        && (!before || before.role === 'title' || before.role === 'subtitle' || /[.!?…”’"')）]$/u.test(blockText(before)))
    })
    return heads.length < 2 ? [] : heads.filter(block => !answered.has(blockText(block))).map(block => lineOf(group, block, blocks))
  })
}

const notHeadings = flags => new Set(array(flags).flatMap(flag => array(flag.notHeadings))
  .filter(entry => squash(entry?.reason)).map(entry => squash(entry.text)))

// Lines nobody has answered for. A `titles` or `subtitles` entry answers by the role it sets, so an entry
// written after the marking step ran still shows here until that step runs again.
export function unmarkedHeadings(materialization, flags, { marked = true } = {}) {
  const answered = notHeadings(flags)
  if (!marked) for (const flag of array(flags)) for (const entry of [...array(flag.titles), ...array(flag.subtitles)]) answered.add(squash(entry.text))
  return headingLikeLines(materialization).filter(line => !answered.has(line.text))
}

export function unmarkedHeadingMessage(lines) {
  return `这些行看着像篇名或小标题，还没有人说明是不是。请对照原页逐行定，写进 source-flags：是篇名写 titles，`
    + `是小标题写 subtitles，都不是写 notHeadings（要带 reason）。写好后用 --redo-from subtitles-watermarks 重跑，不带它标不上，会对同样的行再停：\n${lines.map(({ groupId, page, text, place, centred }) =>
      `${groupId.split(':').at(-1)}${page ? ` 第 ${page} 页` : ''} · 像${place}${centred ? '（居中）' : ''}：${text}`).join('\n')}`
}

export const glanceMessage = lines => `这几篇已标小标题，另有 ${lines.length} 行短行没标，多半是地址、日期、票价，请对原页看一眼（不挡流程）：${
  lines.map(({ groupId, page, text }) => `\n- ${groupId.split(':').at(-1)}${page ? ` 第 ${page} 页` : ''}：${text}`).join('')}`

export const sentenceHeadMessage = lines => `这些短句句末有句号，单独成段，也可能是加粗的小标题，请对原页看一眼（不挡流程，是就写进 source-flags 的 subtitles）：${
  lines.map(({ groupId, page, text }) => `\n- ${groupId.split(':').at(-1)}${page ? ` 第 ${page} 页` : ''}：${text}`).join('')}`

// Titles of cloze and grammar passages: named for the reader, nothing to mark yet.
export function untitledFamilyMessage(materialization) {
  const lines = headingLikeLines(materialization, new Set(['cloze', 'grammar-fill'])).filter(({ place }) => place === '篇名')
  return lines.length ? `完形、语法填空的篇名现在排不出来，不用标，只列给你看：${
    lines.map(({ groupId, page, text }) => `\n- ${groupId.split(':').at(-1)}${page ? ` 第 ${page} 页` : ''}：${text}`).join('')}` : ''
}
