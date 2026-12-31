import { useLayoutEffect, useRef, type RefObject } from 'react'
import { ensurePaperFontRuns, paperFontRunReady, paperFontsReady, requiredPaperFontRuns, PaperFontError } from '../../shared-ui/papersurface/paperFontLoader'
import type { PaperFontAsset } from '../../shared-ui/papersurface/paperFontBytes'
import type { PaperFontRun } from '../../shared-ui/papersurface/paperSurfaceFontRuns'

const blockedFont = 'data-pending-lecture-paper-font'

// Prepare only glyphs that the mounted lecture is about to paint. Pending
// elements retain layout but are hidden until their verified faces are ready.
export function useLecturePaperFonts(
  ref: RefObject<HTMLElement | null>,
  enabled: boolean,
  paperId: string,
  reportError: (message: string) => void,
) {
  const failure = useRef<{ paperId: string; assets: PaperFontAsset[] } | null>(null)

  useLayoutEffect(() => {
    const root = ref.current
    if (!enabled || !root) return
    if (failure.current?.paperId !== paperId) failure.current = null
    let disposed = false
    let revision = 0
    let attempted: string | undefined
    const blocked = new Set<Element>()

    function scan() {
      if (disposed || !root?.isConnected) return
      for (const element of blocked) element.removeAttribute(blockedFont)
      blocked.clear()
      const runs = new Map<string, PaperFontRun>()
      const missing = new Map<string, PaperFontAsset>()
      let visiblePaperText = false
      const range = document.createRange()
      const faces = new Map<Element, { bold: boolean; italic: boolean } | null>()
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const element = node.parentElement
        const text = node.textContent
        if (!element || !text?.trim()) continue
        let face = faces.get(element)
        if (face === undefined) {
          const style = getComputedStyle(element)
          face = style.visibility !== 'visible' || !/EQB (Termes|Source Han Serif)/.test(style.fontFamily) ? null
            : { bold: Number(style.fontWeight) >= 600, italic: /^(italic|oblique)/.test(style.fontStyle) }
          faces.set(element, face)
        }
        if (!face) continue
        const run = { text, ...face }
        // Opening the lecture scans the whole paper in one click, and nearly all
        // of it is ready. Only text still missing a face, or text that can clear
        // an earlier failure, needs the costlier look at whether it is painted.
        const ready = paperFontRunReady(run)
        if (ready && (visiblePaperText || !failure.current)) continue
        if (element.closest('style, script, [hidden], .visually-hidden, [data-paper-ui]')) continue
        range.selectNodeContents(node)
        if (!range.getClientRects().length) continue
        visiblePaperText = true
        if (ready) continue
        const key = JSON.stringify(run)
        // A character no paper face has draws in the fallback font (BUB-372).
        const assets = requiredPaperFontRuns([run])
        if (paperFontsReady(assets)) continue
        blocked.add(element)
        runs.set(key, run)
        for (const asset of assets) {
          if (!paperFontsReady([asset])) missing.set(asset.sha256, asset)
        }
      }
      for (const element of blocked) element.setAttribute(blockedFont, '')
      const previous = failure.current
      if (visiblePaperText && previous && !previous.assets.some(asset => missing.has(asset.sha256))) {
        failure.current = null
        reportError('')
      }
      const signature = JSON.stringify([...missing.keys()].sort())
      if (signature === attempted) return
      attempted = signature
      const current = ++revision
      if (!runs.size) return
      // Each run subscribes to the shared byte/Face promises. A failed face
      // does not prevent another independent run from becoming visible.
      void Promise.allSettled([...runs.values()].map(run => ensurePaperFontRuns([run]))).then(results => {
        if (disposed || !root?.isConnected || revision !== current) return
        const rejected = results.find(result => result.status === 'rejected')
        if (rejected) {
          failure.current = { paperId, assets: [...missing.values()].filter(asset => !paperFontsReady([asset])) }
          reportError(rejected.reason instanceof PaperFontError ? rejected.reason.message : new PaperFontError(rejected.reason).message)
          // Reconcile successfully registered faces without relaunching the
          // failed ones during the same visit.
          attempted = JSON.stringify(failure.current.assets.map(asset => asset.sha256).sort())
        } else {
          failure.current = null
          reportError('')
        }
        scan()
      })
    }

    const observer = new MutationObserver(scan)
    observer.observe(root, { subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['class', 'hidden', 'style'] })
    window.addEventListener('resize', scan)
    scan()
    return () => {
      disposed = true
      observer.disconnect()
      window.removeEventListener('resize', scan)
      for (const element of blocked) element.removeAttribute(blockedFont)
    }
  }, [ref, enabled, paperId, reportError])
}
