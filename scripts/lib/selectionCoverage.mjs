// 卷面每段英文都要能划选查词（Owner 12-19 两次报「划了没反应」：七选五选项框、题干按钮）。
// 在已渲染的 PaperSurface 上走一遍文字：每个含英文的文字节点要么在叶子容器里（app 的 mapDomSelection 认得），
// 要么在不让选的名单里。名单和 mapDomSelection 共用 shared/paper-selection/domSelectors.mjs。
import assert from 'node:assert/strict'
import { LEAF_TEXT_SELECTOR, SELECTION_FORBIDDEN_SELECTOR } from '../../shared/paper-selection/domSelectors.mjs'

// 卷面上故意不让选的英文（不是正文、题干或选项）：页眉页脚、题型说明。新增时写明原因。
export const SELECTION_UNSUPPORTED_SELECTOR = [
  '[aria-hidden="true"]', '[hidden]',
].join(',')

export async function assertPaperTextSelectable(page, label, { root = '.ps-surface' } = {}) {
  const missing = await page.evaluate(({ root, leaf, forbidden, unsupported }) => {
    const out = []
    for (const host of document.querySelectorAll(root)) {
      const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!/[A-Za-z]{2}/u.test(node.textContent ?? '')) continue
        const el = node.parentElement
        if (!el || el.closest(forbidden) || el.closest(unsupported) || el.closest(leaf)) continue
        const path = []
        for (let at = el; at && at !== host && path.length < 4; at = at.parentElement) path.push(at.className || at.tagName)
        out.push(`${path.join(' < ')}: ${node.textContent.trim().slice(0, 40)}`)
      }
    }
    return [...new Set(out)]
  }, { root, leaf: LEAF_TEXT_SELECTOR, forbidden: SELECTION_FORBIDDEN_SELECTOR, unsupported: SELECTION_UNSUPPORTED_SELECTOR })
  assert.deepEqual(missing, [], `${label}: English text that cannot be selected for look-up (add it to mapDomSelection or the unsupported list)`)
}
