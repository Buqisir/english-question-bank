#!/usr/bin/env node
// 字帖页眉页脚（BUB-641）：标题、来源写得再长，后面跟着的字也要整个印出来——
// 一周练字册的「周一 __月__日」、答案页的「· 答案」、页脚的「第 1 / 3 页」。
// 用服务器出 PDF 的同一条路（inspectAndPrintCopybook），预览和 PDF 是同一份 HTML 和 CSS。
import assert from 'node:assert/strict'
import { chromium } from '../app/node_modules/playwright/index.mjs'
import { embeddedPaperFontCss } from '../server/paper-fonts.mjs'
import { copybookFontDataUrls, inspectAndPrintCopybook } from '../server/workshop/copybookPdf.mjs'
import { renderCopybookDocumentHtml } from '../shared/copybook/copybookHtml.mjs'
import { COPYBOOK_LIMITS, createCopybookBlock, defaultCopybookRecipe } from '../shared/copybook/copybookRecipe.mjs'

const longTitle = '高一（3）班英语书法练习'.repeat(9).slice(0, COPYBOOK_LIMITS.title)
const text = 'I am writing to invite you to our English Poetry Evening this Friday.'
const recipe = (title, paper, block = {}) => ({
  ...defaultCopybookRecipe(title),
  paper: { ...defaultCopybookRecipe().paper, ...paper },
  blocks: [1, 2, 3].map(day => createCopybookBlock(`b${day}`, {
    text, ...(paper.week && { day }), ...block,
    source: { kind: 'bank', paperId: `p${day}`, part: 'passage', label: `202${day} 年普通高等学校招生全国统一考试（新课标 I 卷）英语 · 阅读` },
  })),
})
const cloze = { layout: 'cloze', blanks: [2, 5] }
const named = [{ id: 's', displayName: '阿卜杜勒·买买提江·吐尔逊' }]
const cases = [
  ['一周练字册', recipe(longTitle, { week: true })],
  ['一周练字册，限时', recipe(longTitle, { week: true, timer: { minutes: 5 } })],
  ['一周练字册，每人一张', recipe(longTitle, { week: true }), named],
  ['一周练字册，A3 对折', recipe(longTitle, { week: true, fold: 'a3' })],
  ['答案页', recipe(longTitle, {}, cloze)],
  ['答案页，A3 对折', recipe(longTitle, { fold: 'a3' }, cloze)],
  ['短标题', recipe('第一周', { week: true }, cloze)],
]

const browser = await chromium.launch({ channel: 'chromium' })
try {
  for (const [name, value, students = null] of cases) {
    const html = renderCopybookDocumentHtml(value, { students, fontUrls: copybookFontDataUrls(), paperFontCss: embeddedPaperFontCss() })
    const page = await browser.newPage()
    const expectedPages = html.match(/class="workshop-print-page/g).length
    await inspectAndPrintCopybook(page, html, { expectedPages, expectedCopies: 1 })
    const pages = await page.evaluate(() => [...document.querySelectorAll('.cb-head')].map(head => {
      const sheet = head.parentElement, foot = sheet.querySelector('.cb-foot')
      // 从字往上找：任何一层把它截掉，都算没印出来。
      const whole = node => {
        const range = document.createRange()
        range.selectNodeContents(node)
        const box = (node.hasChildNodes() ? range : node).getBoundingClientRect()
        for (let at = node; at !== sheet; at = at.parentElement) {
          const edge = at.getBoundingClientRect()
          if (getComputedStyle(at).overflowX !== 'visible' && (box.right > edge.right + 0.5 || box.left < edge.left - 0.5)) return false
        }
        const limit = head.getBoundingClientRect()
        return box.width > 0 && box.right <= limit.right + 0.5
      }
      const title = head.querySelector('.cb-title'), tail = title.lastElementChild, field = head.querySelector('.cb-name')
      const has = tail && /月.*日|答案/.test(tail.textContent)
      const number = foot.lastElementChild
      return {
        tail: has ? tail.textContent.trim() : '',
        tailWhole: has && whole(tail),
        lines: has ? [...tail.querySelectorAll('i')].filter(line => line.getBoundingClientRect().width > 20 && whole(line)).length : 0,
        clear: !field || title.getBoundingClientRect().right < field.getBoundingClientRect().left,
        number: number.textContent, numberLines: Math.round(number.getBoundingClientRect().height / parseFloat(getComputedStyle(number).lineHeight)),
        numberWhole: whole(number),
      }
    }))
    await page.close()
    assert.ok(pages.length > 0, name)
    for (const [index, at] of pages.entries()) {
      const where = `${name} 第 ${index + 1} 面：${JSON.stringify(at)}`
      const answer = at.number.startsWith('答案')
      if (answer) assert.equal(at.tail, '· 答案', where)
      else if (value.paper.week) assert.match(at.tail, /^周[一二三四五六日]月日$/, where)
      if (answer || value.paper.week) assert.ok(at.tailWhole, `标题后面的字被截了。${where}`)
      if (!answer && value.paper.week) assert.equal(at.lines, 2, `填写线少了。${where}`)
      assert.ok(at.clear, `标题压到班级姓名了。${where}`)
      assert.ok(at.numberWhole && at.numberLines === 1, `页码折行或被截了。${where}`)
    }
    if (value.blocks[0].layout === 'cloze') assert.ok(pages.some(at => at.tail === '· 答案'), `${name}：没有答案页`)
    console.log(`ok ${name}（${pages.length} 面）`)
  }
} finally {
  await browser.close()
}
