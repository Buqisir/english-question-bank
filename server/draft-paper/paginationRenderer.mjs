// draft-desk-b step1 (MF-2/MF-6, plan.md "步1 — 服务器分页渲染器 + 实例池";
// decision.md 路甲: 服务器当唯一排版真源).
//
// Input: a complete print HTML string — the same shape
// draftPaperStore.mjs's buildDraftPrintHtml() already produces
// (the complete buildPrintHtml output, including its standard page footer).
// This module does not build that HTML and
// does not know about draft papers, groups, or scores — it only paginates
// whatever complete print HTML string it is given.
//
// Output: { paginatedHtml, pdfBytes, pageCount }.
//
// HARD CONTRACT (spike-gate-dp1.md DP-1 evidence, all four acceptance
// checks passed): pagination and the PDF are produced from ONE Chromium
// page object, in this exact order:
//   1. page.setContent(printHtml) — load the caller's HTML verbatim
//   2. set window.PagedConfig BEFORE injecting the paged.js polyfill — the
//      polyfill reads window.PagedConfig SYNCHRONOUSLY at script-eval time
//      (spike-gate-dp1.md finding #3); setting it after injection is a
//      no-op, pagination silently runs with default config instead
//   3. inject the paged.js polyfill (page.addScriptTag) — this starts
//      pagination automatically once the document is interactive
//   4. wait for pagination to finish (the PagedConfig.after callback)
//   5. serialize the paginated DOM from THIS SAME page (page.content()),
//      then strip every <script> tag from the returned HTML string —
//      page.content() re-serializes the injected ~900KB paged.js polyfill
//      script tag along with the paginated markup; replaying that
//      un-stripped HTML in a client iframe re-runs pagination a SECOND
//      time and (spike-gate-dp1.md finding #1) roughly doubles the page
//      count (9 pages measured -> 12 after an un-stripped replay)
//   6. page.pdf() from THIS SAME page — NOT a fresh page, NOT a fresh
//      browser
//
// It is FORBIDDEN to call page.pdf() on a page that has not been through
// steps 2-4 above (i.e. an un-paginated / pre-paged.js page). Doing so
// would produce a PDF whose page breaks were never verified to match the
// paginated DOM handed to the screen preview — parity between "what the
// teacher sees" and "what prints" is the entire reason this module exists
// (decision.md, tech-recon.md "parity 现状判断"). Any future caller of this
// module MUST go through renderPaginatedPaper(); do not add a second
// entry point that calls page.pdf() directly on unpaginated content.
//
// Latency budget (plan.md: warm <=1s, cold first-render <=3s). All browser
// routes now use the same pinned full Chromium; the resident BrowserContext
// keeps its per-render setup cost bounded. Measured locally: warm-instance
// single render ~700-800ms end-to-end (still inside the <=1s budget, but
// with materially less margin than spike-gate-dp1.md implied — flagged as
// a Should-Watch, not a blocker: production hardware performance is
// unverified, and PO-2's "重新排版中… loading + debounce" UX already
// assumes non-instant renders). Cold start (chromium.launch() + first
// render) ~1.3-1.5s, comfortably inside the <=3s budget.

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { abcdLayoutRules } from '../../shared/paper-canonical/abcdLayout.mjs'
import { withChromiumPage } from './chromiumPool.mjs'
import { assertPaperFontsLoaded, setPaperContent, withEmbeddedPaperFonts } from '../paper-fonts.mjs'
import { milliseconds } from './paginationTiming.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..', '..')

// pagedjs ships an npm "exports" map that does NOT expose ./dist/* or even
// ./package.json as importable subpaths — `require.resolve('pagedjs/dist/
// paged.polyfill.js')` throws ERR_PACKAGE_PATH_NOT_EXPORTED regardless of
// install layout, so Node's own resolver can't be leaned on for the actual
// polyfill FILE (verified locally against the installed pagedjs@0.4.3).
// This candidate-path lookup mirrors draftPaperStore.mjs's existing
// vivliostyleBin lookup (same repo, same problem shape: multiple possible
// install layouts — hoisted to repo root vs local to server/).
const PAGEDJS_POLYFILL_CANDIDATES = ['paged.polyfill.min.js', 'paged.polyfill.js'].flatMap(file => [
  path.join(rootDir, 'server', 'node_modules', 'pagedjs', 'dist', file),
  path.join(rootDir, 'node_modules', 'pagedjs', 'dist', file),
  path.join(rootDir, 'app', 'node_modules', 'pagedjs', 'dist', file),
])

function resolvePagedjsPolyfillPath() {
  for (const candidate of PAGEDJS_POLYFILL_CANDIDATES) {
    if (existsSync(candidate)) return candidate
  }
  const error = new Error(
    'pagedjs polyfill not found (dist/paged.polyfill.js in any of the usual node_modules locations). ' +
      'Install with: npm install pagedjs --prefix server',
  )
  // Typed classifier: route handlers (draftPaperRoutes.mjs sendDraftMutationError)
  // map RENDERER_MISSING to 503 "renderer unavailable" without substring-matching
  // "not found", which would also match the per-item data error
  // "questionGroupId not found: <id>" thrown on the same export path by
  // resolveDraftExportItems (draftPaperStore.mjs).
  error.code = 'RENDERER_MISSING'
  throw error
}

// paged.js 0.4.3 runs its layout queue on requestAnimationFrame: every page
// waits for a frame (~16.7 ms), which was most of the paged phase (BUB-325:
// 9 pages 250 ms, of which ~40 ms layout). Tick on a MessageChannel task
// instead — still one task per step, so observers and layout run between
// steps; the per-page signatures (text, group page, top, height) measured
// identical across 9/18/26-page papers. Read and patched once per process.
let pagedjsSource = null
function pagedjsPolyfillSource() {
  if (pagedjsSource) return pagedjsSource
  const source = readFileSync(resolvePagedjsPolyfillPath(), 'utf8')
  const tick = /this\.tick ?= ?requestAnimationFrame/g
  const scheduler = '(function(){var c=new MessageChannel(),q=[];c.port1.onmessage=function(){var f=q.shift();f&&f()};'
    + 'return function(f){q.push(f);c.port2.postMessage(0)}})()'
  pagedjsSource = replaceOnce(source, tick, `this.tick=${scheduler}`, 'queue tick')
  return pagedjsSource
}

function replaceOnce(source, pattern, replacement, name) {
  const matches = source.match(pattern) || []
  if (matches.length !== 1) {
    throw Object.assign(new Error(`paged.js ${name} not found exactly once (${matches.length}); pagedjs changed?`),
      { code: 'RENDERER_MISSING' })
  }
  return source.replace(pattern, () => replacement)
}

// paged.js 0.4.3 takes every element with a style attribute for a hidden one
// (its filter only spares those that set another display), so a heading's
// break-after: avoid skips the native table or sized figure right behind it and
// lands on the question after. A page end at that question then pushed the whole
// passage to the next page, or left it overflowing. Only the block products get
// the fix: older products replay saved plans that were made with the bug.
let blockPagedjsSource = null
function blockPagedjsPolyfillSource() {
  blockPagedjsSource ??= replaceOnce(pagedjsPolyfillSource(), /querySelectorAll\("\[style\]"\)/g,
    `querySelectorAll('[style*="display:none"],[style*="display: none"]')`, 'inline-style filter')
  return blockPagedjsSource
}
const isBlockProduct = html => html.includes('<style data-pdf-block-product="')

// Spike used the same ceiling (spike-pagedjs-gate.mjs); real renders finish
// in ~130ms of that budget, so this is slack for a cold/loaded machine, not
// an expected normal wait.
const PAGEDJS_TIMEOUT_MS = 45_000

function stripScriptTags(html) {
  return html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
}

// Renders `printHtml` through paged.js and returns the paginated DOM (with
// the paged.js polyfill script stripped) plus a same-source PDF and page
// count. See module header for the locked render order this function
// implements.
//
// BUB-325 preview options (the draft workbench's ?fonts=web preview):
// - embedFonts: false returns renderer-form HTML (fonts named by the render
//   origin) instead of re-embedding ~32 MB of base64; callers that hand HTML
//   to a consumer must run withEmbeddedPaperFonts themselves.
// - onSerialized(result) is called with { paginatedHtml, pageCount,
//   inspection } as soon as the paginated DOM is serialized, before page.pdf()
//   runs on the same page, so a preview need not wait for the PDF.
// - resident: true renders on the pool's kept page, whose paper fonts are
//   already loaded (~550 ms per render on a fresh page). setContent replaces
//   the whole document each time, so nothing from the last render is read.
// - signal: left undefined, a queued render is withdrawn when the requesting
//   client disconnects (B9). Pass null for a render other requests share.
export async function renderPaginatedPaper(printHtml, {
  inspect = null, timing = null, generatePdf = true, embedFonts = true, onSerialized = null, resident = false,
  fontSubset = !resident, signal, serializeHtml = true,
} = {}) {
  if (typeof printHtml !== 'string' || !printHtml.trim()) {
    throw new Error('renderPaginatedPaper: printHtml must be a non-empty string')
  }
  // A measuring render (generatePdf: false) never serializes anyway; only a
  // serialized-HTML callback cannot be honoured without the HTML.
  if (!serializeHtml && onSerialized) {
    throw new Error('renderPaginatedPaper: serializeHtml:false cannot call onSerialized')
  }
  const polyfillSource = isBlockProduct(printHtml) ? blockPagedjsPolyfillSource() : pagedjsPolyfillSource()

  return withChromiumPage(async (page) => {
    // Paper fonts load by URL from verified in-memory bytes, not as ~32 MB of
    // base64 per render. The returned HTML gets the embedded data back. Every
    // declared face is loaded and checked before measuring page boundaries,
    // including a paper family Chromium would silently replace.
    // BUB-368: sub-phase timings (fonts, pre-layout measuring, paged.js,
    // serialization) so Server-Timing shows where a render's time goes.
    let phaseAt = performance.now()
    const phaseDone = name => {
      const now = performance.now()
      if (timing) timing[name] = milliseconds(now - phaseAt)
      phaseAt = now
    }
    // BUB-375: a page used for this one render loads per-paper font subsets
    // (~0.06 s instead of ~0.5 s); the resident page keeps the full faces.
    // fontSubset: false forces the full faces (comparison checks).
    await setPaperContent(page, printHtml, { subset: fontSubset && !resident })
    phaseDone('fontsMs')
    // Source-reference PNGs are answer-only frozen content. A load event alone
    // also fires for failed images: require decode and natural dimensions before
    // pagination/PDF, without changing the student renderer's image registry.
    await page.evaluate(async () => {
      for (const image of document.querySelectorAll('[data-reference-figure] img')) {
        await image.decode()
        if (!image.complete || !image.naturalWidth || !image.naturalHeight) {
          throw new Error('Frozen source-reference image failed browser decoding')
        }
      }
    })

    // Planned exports move a group with its immediately preceding chrome,
    // including grammar-fill's wrapped heading and instruction as one unit.
    // Natural preview/Print HTML never contains these markers and is untouched.
    await page.evaluate(() => {
      for (const group of document.querySelectorAll('section[data-pdf-planned-break]')) {
        let anchor = group
        while (anchor.previousElementSibling?.matches('.section-header, .reading-meta-instruction, .page-break, .canonical-grammar-fill-opening')) {
          anchor = anchor.previousElementSibling
        }
        if (anchor !== group) {
          group.removeAttribute('data-pdf-planned-break')
          anchor.setAttribute('data-pdf-planned-break', '')
        }
      }
    })

    // New student products change body size, so source column hints must be
    // remeasured with the loaded fonts. Historical rendering stays untouched.
    const studentProduct = printHtml.includes('data-pdf-student-product=')
    const economyBalance = printHtml.includes('data-pdf-economy-balance="v1"')
    if (economyBalance) await page.evaluate(() => {
      // Tag ownership without wrapping nodes or changing any source spacing.
      for (const group of document.querySelectorAll('section[data-canonical-group-id]')) {
        const id = group.getAttribute('data-canonical-group-id')
        group.setAttribute('data-pdf-economy-block', id)
        let chrome = group.previousElementSibling
        while (chrome?.matches('.section-header, .reading-meta-instruction, .page-break')) {
          if (!chrome.matches('.page-break')) chrome.setAttribute('data-pdf-economy-block', id)
          chrome = chrome.previousElementSibling
        }
      }
    })
    const measureOptions = ({ prepare, minimumGutterPx, fitSafetyPx, twipPx }) => {
      const root = prepare ? document : document.querySelector('.pagedjs_pages')
      const failures = []
      for (const options of root.querySelectorAll('.canonical-options,.options-grid--listening')) {
        let overflow = options.scrollWidth > options.clientWidth + 1
        const measuredColumns = getComputedStyle(options).gridTemplateColumns.split(' ').length
        const preserveGutter = measuredColumns > 1 && (options.matches('.options-grid--listening')
          || options.closest('[data-canonical-group-type="reading"]'))
        for (const cell of options.children) {
          const box = cell.getBoundingClientRect()
          const nextBox = cell.nextElementSibling?.getBoundingClientRect()
          const sharesRow = nextBox && Math.abs(nextBox.top - box.top) < 1 && nextBox.left > box.left
          const textLimit = sharesRow ? nextBox.left - minimumGutterPx - fitSafetyPx : box.right - fitSafetyPx
          const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT)
          const range = document.createRange()
          while (walker.nextNode()) {
            if (!walker.currentNode.textContent.trim()) continue
            range.selectNodeContents(walker.currentNode)
            // Canonical advances round outward to whole twips; Chromium boxes
            // round to subpixels. Keep the gutter without rejecting sub-twip noise.
            if ([...range.getClientRects()].some(rect => rect.left < box.left - 1 || rect.right > box.right + 1
              || (preserveGutter && rect.right > textLimit + twipPx))) overflow = true
          }
        }
        if (!overflow) continue
        if (prepare) options.setAttribute('data-pdf-single-column', '')
        else failures.push(options.closest('[data-canonical-question-id]')?.getAttribute('data-canonical-question-id') || 'options')
      }
      return failures
    }
    const optionSafety = {
      minimumGutterPx: abcdLayoutRules.minimumGutterTwip / 20 * 96 / 72,
      fitSafetyPx: abcdLayoutRules.fitSafetyTwip / 20 * 96 / 72,
      twipPx: 96 / 72 / 20,
    }
    if (studentProduct) await page.evaluate(measureOptions, { ...optionSafety, prepare: true })

    // Answer booklets retain their automatic column widths unless whole-word
    // minimums exceed the A4 content width. Measure with loaded print fonts.
    await page.evaluate(() => {
      if (document.body.dataset.pdfEdition !== 'answerOnly') return
      for (const table of document.querySelectorAll('.answer-keys--5')) {
        const probe = document.createElement('div')
        probe.style.cssText = `position:absolute;visibility:hidden;width:${getComputedStyle(table).getPropertyValue('--answer-content-width')}`
        document.body.append(probe)
        const overflows = () => {
          probe.replaceChildren(table.cloneNode(true))
          return probe.firstElementChild.getBoundingClientRect().width > probe.getBoundingClientRect().width + 1
        }
        if (overflows()) {
          // Alternatives such as While/Though/Although count as one word. Let
          // them wrap after a slash before falling back to splitting words.
          for (const value of table.querySelectorAll('.answer-value')) {
            const walker = document.createTreeWalker(value, NodeFilter.SHOW_TEXT)
            const texts = []
            while (walker.nextNode()) texts.push(walker.currentNode)
            for (const node of texts) {
              const parts = node.data.split(/(?<=\p{L}\/)(?=\p{L})/u)
              if (parts.length > 1) node.replaceWith(...parts.flatMap((part, index) => index ? [document.createElement('wbr'), part] : [part]))
            }
          }
          if (overflows()) table.classList.add('answer-keys--bounded')
        }
        probe.remove()
      }
    })

    // Step 2: PagedConfig BEFORE step 3's polyfill injection — order is load-bearing,
    // see module header + spike-gate-dp1.md finding #3.
    await page.evaluate(() => {
      window.__pagedDone = false
      window.PagedConfig = {
        auto: true,
        after: (flow) => {
          window.__pagedDone = true
          window.__pagedPageCount = flow.pages.length
        },
      }
    })

    // Step 3: inject the polyfill. It reads window.PagedConfig synchronously
    // at script-eval time and (document is already 'load'-complete) starts
    // pagination immediately.
    // BUB-686: Paged.js ignores break-after:avoid between a section heading and a
    // group which itself starts on the page but whose first line does not fit.
    // Layouts which ask for it move the whole heading run (part, section,
    // instruction) with its group unless two printed lines follow it.
    if (printHtml.includes('data-pdf-keep-headings="v1"')) await page.evaluate(() => {
      const chrome = '.section-header,.reading-meta-instruction,.canonical-grammar-fill-opening'
      const group = 'section[data-canonical-group-id]'
      const headings = `${chrome},.canonical-reading-title,.canonical-reading-passage-letter,.canonical-reading-subtitle,.canonical-reading-column-heading,.canonical-listening-chrome,.canonical-listening-segment-cue,[data-canonical-writing-chrome-role],h1,h2,h3,h4`
      const solids = 'img,svg,table,.writing-answer-box'
      // Printed text lines inside root which end before the boundary point.
      const linesBefore = (root, container, offset, skip) => {
        const lines = []
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
        while (walker.nextNode()) {
          const node = walker.currentNode
          const range = document.createRange()
          range.selectNodeContents(node)
          if (range.comparePoint(container, offset) < 0) break
          if (container === node) range.setEnd(node, offset)
          if (!range.toString().trim() || node.parentElement.closest('style,script') || (skip && node.parentElement.closest(skip))) continue
          for (const rect of range.getClientRects()) {
            const middle = (rect.top + rect.bottom) / 2
            if (rect.width && rect.height && !lines.some(line => Math.abs(line - middle) < rect.height / 2)) lines.push(middle)
          }
        }
        return lines.length
      }
      const solidBefore = (root, container, offset) => [...root.querySelectorAll(solids)].some((node) => {
        const range = document.createRange()
        range.selectNode(node)
        return range.comparePoint(container, offset) > 0 && node.getBoundingClientRect().height > 0
      })
      window.__pagedBefore = () => window.Paged.registerHandlers(class extends window.Paged.Handler {
        onOverflow(overflow, rendered) {
          if (!overflow) return undefined
          const { startContainer, startOffset } = overflow
          const start = startContainer.nodeType === Node.ELEMENT_NODE
            ? startContainer.childNodes[startOffset] || startContainer : startContainer
          let anchor = (start.nodeType === Node.ELEMENT_NODE ? start : start.parentElement)?.closest(`${group},${chrome}`)
          if (!anchor || !rendered.contains(anchor)) return undefined
          while (anchor.parentElement?.closest(chrome)) anchor = anchor.parentElement.closest(chrome)
          if (anchor.matches(group) && (anchor.hasAttribute('data-split-from')
            || solidBefore(anchor, startContainer, startOffset)
            || linesBefore(anchor, startContainer, startOffset, headings) >= 2)) return undefined
          while (anchor.previousElementSibling?.matches(chrome)) anchor = anchor.previousElementSibling
          if (anchor === start) return undefined
          const range = document.createRange()
          range.setStartBefore(anchor)
          range.setEndAfter(rendered.lastChild)
          // A run which already opens its page has nowhere better to go.
          if (!linesBefore(rendered, range.startContainer, range.startOffset)
            && !solidBefore(rendered, range.startContainer, range.startOffset)) return undefined
          return range
        }
      })
      window.PagedConfig.before = () => window.__pagedBefore()
    })
    // BUB-734: Paged.js honours break-after:avoid only when the page ends exactly
    // before the next sibling, and then moves that one element. A first table row
    // which does not fit, or a title above a caption, still left the title alone.
    // Here a page end before a table or figure takes along the keep-with-next
    // elements right in front of it, as many as fill at most a quarter page.
    if (isBlockProduct(printHtml)) await page.evaluate(() => {
      const GRAPHIC = 'table,figure,.canonical-reading-heading-figure'
      const shown = node => (node.nodeType === Node.ELEMENT_NODE ? node.getBoundingClientRect().height > 0 : Boolean(node.textContent.trim()))
      const before = (node) => {
        let previous = node.previousSibling
        while (previous && !shown(previous)) previous = previous.previousSibling
        return previous
      }
      const kept = (node, previous) => {
        if (previous.nodeType !== Node.ELEMENT_NODE) return null
        if (previous.dataset.breakAfter === 'avoid') return previous
        // Two tables printed as one: the first may end with the title row of the second.
        const last = node.nodeName === 'TABLE' && previous.nodeName === 'TABLE' && previous.rows[previous.rows.length - 1]
        return last && last.hasAttribute('data-pdf-group-row') ? last : null
      }
      const earlier = window.PagedConfig.before
      window.PagedConfig.before = () => {
        earlier?.()
        window.Paged.registerHandlers(class extends window.Paged.Handler {
          onOverflow(overflow, rendered) {
            if (!overflow) return undefined
            const { startContainer, startOffset } = overflow
            const inText = startContainer.nodeType === Node.TEXT_NODE
            if (inText && startContainer.data.slice(0, startOffset).trim()) return undefined
            let node = inText ? startContainer : startContainer.childNodes[startOffset]
            // Only in front of a table or figure. Section headings are planned for with
            // the pages they have: keeping them too cost a paper its eighth page.
            const element = node?.nodeType === Node.TEXT_NODE ? node.parentElement : node
            if (!element?.closest?.(GRAPHIC) && !element?.nextElementSibling?.matches(GRAPHIC)) return undefined
            const room = rendered.closest('.pagedjs_area').getBoundingClientRect().height / 4
            // Paged.js may have moved the nearest one already.
            const height = item => item.getBoundingClientRect().height
            let taken = node?.dataset?.breakAfter === 'avoid' ? height(node) : 0
            let moved = false
            while (node && node !== rendered) {
              const previous = before(node)
              const keep = previous && kept(node, previous)
              if (keep) {
                if (taken && taken + height(keep) > room) break
                taken += height(keep)
                node = keep
                moved = true
              } else if (previous) break
              else node = node.parentNode
            }
            // Everything on the page belongs together: it has nowhere better to go.
            if (!moved || !node || node === rendered) return undefined
            const range = document.createRange()
            range.setStartBefore(node)
            range.setEndAfter(rendered.lastChild)
            return range
          }
        })
      }
    })
    phaseDone('prepareMs')
    await page.addScriptTag({ content: polyfillSource })

    // Step 4: wait for pagination to finish.
    try {
      await page.waitForFunction('window.__pagedDone === true', { timeout: PAGEDJS_TIMEOUT_MS })
    } catch (error) {
      // RENDER_TIMEOUT: draftPaperRoutes 据此回 503 + retryable（再排一次可能就好），不当成数据错误。
      throw Object.assign(new Error(
        `renderPaginatedPaper: paged.js pagination did not complete within ${PAGEDJS_TIMEOUT_MS}ms ` +
          `(${error instanceof Error ? error.message : String(error)})`,
      ), { code: 'RENDER_TIMEOUT', renderStep: 'pagedjs' })
    }
    phaseDone('pagedMs')
    const pageCount = await page.evaluate(() => window.__pagedPageCount)
    if (economyBalance) await page.evaluate(() => {
      const pages = [...document.querySelectorAll('.pagedjs_page')]
      const blocks = [...document.querySelectorAll('.pagedjs_pages [data-pdf-economy-block]')]
      const hasOtherContent = (content, members) => {
        const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT)
        while (walker.nextNode()) {
          const node = walker.currentNode
          if (!node.textContent.trim() || node.parentElement.closest('style,script')) continue
          if (members.some(member => member.contains(node))) continue
          const range = document.createRange()
          range.selectNodeContents(node)
          if ([...range.getClientRects()].some(rect => rect.width && rect.height)) return true
        }
        for (const node of content.querySelectorAll('img,svg,table,.writing-answer-box')) {
          if (members.some(member => member.contains(node))) continue
          const rect = node.getBoundingClientRect()
          if (rect.width && rect.height) return true
        }
        return false
      }
      for (const group of document.querySelectorAll('.pagedjs_pages section[data-canonical-group-id]')) {
        const id = group.getAttribute('data-canonical-group-id')
        const members = blocks.filter(node => node.getAttribute('data-pdf-economy-block') === id)
        // Never rearrange a split group, a shared page, or the paper opening.
        if (members.filter(node => node.matches('section[data-canonical-group-id]')).length !== 1) continue
        const pageElement = group.closest('.pagedjs_page')
        const content = pageElement.querySelector('.pagedjs_page_content')
        const area = pageElement.querySelector('.pagedjs_area').getBoundingClientRect()
        if (hasOtherContent(content, members)) continue
        const here = members.filter(node => node.closest('.pagedjs_page') === pageElement)
        const orphaned = members.filter(node => !here.includes(node))
        const previousPage = pages[pages.indexOf(pageElement) - 1]
        if (orphaned.some(node => node.closest('.pagedjs_page') !== previousPage
          || !node.matches('.section-header, .reading-meta-instruction'))) continue
        if (orphaned.length && !hasOtherContent(previousPage.querySelector('.pagedjs_page_content'), orphaned)) continue
        // Try bringing only the orphaned chrome into existing spare space.
        // Roll back if this would make the page dense; it is not a keep rule.
        const origins = orphaned.map(node => ({ node, parent: node.parentNode, next: node.nextSibling }))
        for (const node of orphaned) here[0].parentNode.insertBefore(node, here[0])
        const rects = members.flatMap(node => [node, ...node.querySelectorAll('img,svg,table,.writing-answer-box')])
          .map(node => node.getBoundingClientRect())
        const top = Math.min(...rects.map(rect => rect.top))
        const bottom = Math.max(...rects.map(rect => rect.bottom))
        const lineHeight = parseFloat(getComputedStyle(group).lineHeight)
        const topSpace = top - area.top
        const bottomSpace = area.bottom - bottom
        // Keep two lines of lower slack. Redistribute only a quarter of the
        // remaining imbalance, capped at one line: a nudge, not centering.
        const offset = Math.min(lineHeight, (bottomSpace - topSpace - 2 * lineHeight) / 4)
        if (!(offset > 0) || topSpace < -1 || bottomSpace < offset) {
          for (const { node, parent, next } of origins.reverse()) parent.insertBefore(node, next)
          continue
        }
        for (const node of members) {
          node.style.translate = `0 ${offset}px`
          node.setAttribute('data-pdf-vertical-offset-pt', String(offset * 0.75))
        }
      }
    })
    // A source-level row count is only a lower bound. Validate the actual
    // paginated boxes before returning either HTML or PDF, including fragments
    // Paged.js created despite break-inside: avoid for oversized content.
    const layoutFailure = await page.evaluate((fixedPage) => {
      const pagesByBlock = new Map()
      let answerHeightFailure = null
      const fixedPageAtoms = fixedPage
        ? ', .pagedjs_pages .question, .pagedjs_pages .canonical-option-bank-item' : ''
      for (const element of document.querySelectorAll('.pagedjs_pages .canonical-reading-framed-columns, .pagedjs_pages .canonical-reading-figure, .pagedjs_pages .question[data-canonical-stem-figures], .pagedjs_pages .writing-answer-box, .pagedjs_pages [data-canonical-group-type="listening"] .question' + fixedPageAtoms)) {
        const page = element.closest('.pagedjs_page')
        const area = page.querySelector('.pagedjs_area').getBoundingClientRect()
        const box = element.getBoundingClientRect()
        const id = element.getAttribute('data-canonical-block-id')
          || element.getAttribute('data-ref')
          || element.getAttribute('data-canonical-question-id')
        if (id) {
          const previous = pagesByBlock.get(id)
          if (previous && previous !== page) {
            const splitGroupId = element.closest('[data-canonical-group-id]')?.getAttribute('data-canonical-group-id')
            return { id, reason: 'atomic block split across pages', ...(splitGroupId ? { splitGroupId } : {}) }
          }
          pagesByBlock.set(id, page)
        }
        if (box.top < area.top - 1 || box.bottom > area.bottom + 1
          || box.left < area.left - 1 || box.right > area.right + 1) {
          return { id, reason: 'block exceeds printable page area' }
        }
        if (element.matches('.question[data-canonical-stem-figures]')) {
          for (const img of element.querySelectorAll('figure img')) {
            const rect = img.getBoundingClientRect()
            if (!img.naturalWidth || !img.naturalHeight || rect.height <= 0
              || Math.abs(rect.width / rect.height / (img.naturalWidth / img.naturalHeight) - 1) > 0.01
              || rect.top < box.top - 1 || rect.bottom > box.bottom + 1) {
              return { id, reason: 'stem figure is clipped, distorted or unavailable' }
            }
          }
        }
        for (const child of [element, ...element.querySelectorAll('td, figcaption, .writing-continuation-row, .writing-starter-line, .canonical-application-given, .canonical-application-drawing-area')]) {
          const rect = child.getBoundingClientRect()
          const horizontalOverflow = child.scrollWidth > child.clientWidth + 1
            || rect.left < box.left - 1 || rect.right > box.right + 1
          const verticalOverflow = child.scrollHeight > child.clientHeight + 1
            || rect.top < box.top - 1 || rect.bottom > box.bottom + 1
          if (horizontalOverflow || verticalOverflow) {
            // Only vertical overflow inside an otherwise in-bounds answer box
            // can be repaired by measuring a larger response height.
            const reparableHeight = !horizontalOverflow && rect.top >= box.top - 1
            const answerBoxFamily = reparableHeight && element.matches('.canonical-application-response')
              ? 'application' : reparableHeight && element.matches('.canonical-continuation-response')
                ? 'continuation' : undefined
            const failure = { id, reason: 'content exceeds its layout box', answerBoxFamily }
            if (!answerBoxFamily) return failure
            // A later child or block can still reveal unknown geometry. Such
            // failures take priority over the reparable answer-box height.
            answerHeightFailure ??= failure
          }
        }
      }
      return answerHeightFailure
    }, printHtml.includes('data-pdf-planned-break'))
    if (studentProduct) {
      const failures = await page.evaluate(measureOptions, { ...optionSafety, prepare: false })
      if (failures.length) throw Object.assign(new Error(`选项文字超出列宽：${failures.join(', ')}`), {
        code: 'PAPER_LAYOUT_OVERFLOW',
      })
    }
    if (layoutFailure) {
      throw Object.assign(new Error(`试卷内容超出排版区域：${layoutFailure.id || 'block'} (${layoutFailure.reason})`), {
        code: 'PAPER_LAYOUT_OVERFLOW',
        blockId: layoutFailure.id,
        answerBoxFamily: layoutFailure.answerBoxFamily,
        ...(layoutFailure.splitGroupId ? { splitGroupId: layoutFailure.splitGroupId } : {}),
      })
    }
    const inspection = typeof inspect === 'function'
      ? await inspect(page)
      : null

    // Step 5: serialize from THIS SAME page, then strip every <script> tag —
    // see module header for why an un-stripped replay double-paginates.
    if (!generatePdf) return { pageCount, inspection }
    phaseDone('checkMs')
    // paged.js keeps a hidden copy of the whole source body in a <template>;
    // nothing reads it after pagination (~270 KB per preview). Drop it and the
    // polyfill script in the page before serializing; the PDF is unaffected.
    await page.evaluate(() => {
      for (const node of document.querySelectorAll('template[data-ref="pagedjs-content"], script')) node.remove()
    })
    // BUB-542: a PDF-only caller (the upgrade-pack planner renders a paper a
    // dozen times) skips the serialized copy: page.content() plus the embedded
    // fonts made ~125 MB of strings per render on the API's main thread. The
    // page count is then checked against the live DOM instead.
    if (!serializeHtml) {
      const livePageCount = await page.evaluate(() => document.querySelectorAll('div.pagedjs_page').length)
      if (livePageCount !== pageCount) {
        throw new Error(`renderPaginatedPaper: paged.js reported pageCount=${pageCount} but the DOM has ` +
          `${livePageCount} .pagedjs_page elements — pagination bookkeeping is inconsistent`)
      }
      phaseDone('serializeMs')
      await assertPaperFontsLoaded(page, { load: false })
      const pdfStarted = performance.now()
      let pdfBytes
      try {
        pdfBytes = await page.pdf({ printBackground: true, preferCSSPageSize: true })
      } finally {
        if (timing) timing.pdfMs = milliseconds(performance.now() - pdfStarted)
      }
      return { pdfBytes, pageCount, inspection }
    }
    const rawHtml = await page.content()
    const strippedHtml = stripScriptTags(rawHtml)
    const paginatedHtml = embedFonts ? withEmbeddedPaperFonts(strippedHtml) : strippedHtml
    phaseDone('serializeMs')

    // Sanity check: paged.js's own reported page count should match the
    // number of .pagedjs_page containers actually present in the serialized
    // DOM. A mismatch means something upstream of this function changed
    // (paged.js version bump, a template change touching the pagination
    // container) in a way this module's assumptions no longer cover — fail
    // loudly rather than silently return an inconsistent pageCount. The
    // `<div ` tag prefix (mirroring paginationDomContract.mjs's identical
    // invariant check) targets ONLY real `.pagedjs_page` page containers:
    // paged.js preserves a verbatim copy of the source body inside a hidden
    // `<template data-ref="pagedjs-content">` (removed above since BUB-325,
    // so only rendered pages remain), and Chromium's `outerHTML`
    // serializer does not re-escape `"` inside text content — so a passage
    // / stem / explanation carrying the literal substring
    // `class="pagedjs_page"` (which buildPrintHtml's escapeHtml HTML-escapes
    // but `"` round-trips back to `"` through parsing) re-serializes as
    // inert text containing `class="pagedjs_page"`. A tag-agnostic regex
    // over-counts these inert text occurrences (one in the preserved
    // template copy + one per rendered page that shows that text) and
    // throws a false "bookkeeping is inconsistent" error on a valid
    // render; the `<div ` prefix skips them because text-content `<` is
    // escaped to `<`. `\b` word-boundary (not just "starts with") so
    // this doesn't depend on "pagedjs_page" being the FIRST class token —
    // it isn't always (e.g. `class="pagedjs_page pagedjs_first_page
    // pagedjs_right_page"` today, but class order is paged.js's internal
    // detail, not a contract this module should assume) — and excludes
    // `pagedjs_pages`/`pagedjs_pagebox` (both share "pagedjs_page" as a
    // literal prefix; `\b` requires a non-word character on both sides,
    // and "s"/"b" are word characters, so neither false-matches).
    const domPageCount = (paginatedHtml.match(/<div class="[^"]*\bpagedjs_page\b[^"]*"/g) || []).length
    if (domPageCount !== pageCount) {
      throw new Error(
        `renderPaginatedPaper: paged.js reported pageCount=${pageCount} but the serialized DOM has ` +
          `${domPageCount} .pagedjs_page elements — pagination bookkeeping is inconsistent`,
      )
    }

    onSerialized?.({ paginatedHtml, pageCount, inspection })

    // Step 6: page.pdf() from THIS SAME page — the locked contract this
    // whole module exists to enforce. Do not extract this into a separate
    // function that could be called against an unpaginated page.
    await assertPaperFontsLoaded(page, { load: false })
    const pdfStarted = performance.now()
    let pdfBytes
    try {
      pdfBytes = await page.pdf({
        printBackground: true,
        preferCSSPageSize: true,
      })
    } finally {
      if (timing) timing.pdfMs = milliseconds(performance.now() - pdfStarted)
    }

    return { paginatedHtml, pdfBytes, pageCount, inspection }
  }, { timing, resident, signal })
}
