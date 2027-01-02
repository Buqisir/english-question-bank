import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { ensurePaperFonts, paperFontsReady, requiredPaperFonts } from './paperFontLoader'
import { PaperGroupSkeleton } from '../Skeleton.tsx'
import '../../../../shared/papersurface/fontRendering.css'

// Mount geometry-measuring consumers only after the pinned bytes are ready.

const VerifiedPaperFontContext = createContext(false)

export function VerifiedPaperFontScope({ children }: { children: ReactNode }) {
  return <VerifiedPaperFontContext.Provider value={true}>{children}</VerifiedPaperFontContext.Provider>
}

export function PaperFontGate(props: {
  children: ReactNode
  content?: unknown
  /** 等字体时画的灰块；不给就画一组卷面。 */
  waiting?: ReactNode
}) {
  const verified = useContext(VerifiedPaperFontContext)
  return verified ? props.children : <CompatibilityPaperFontGate {...props} />
}

function CompatibilityPaperFontGate({ children, content = children, waiting }: { children: ReactNode; content?: unknown; waiting?: ReactNode }) {
  const fonts = useMemo(() => requiredPaperFonts(content), [content])
  const key = fonts.map(font => font.sha256).sort().join(':')
  const [errorKey, setErrorKey] = useState<string | null>(null)
  const [, rerender] = useState(0)
  const ready = paperFontsReady(fonts)
  useEffect(() => {
    if (ready || errorKey === key) return
    let active = true
    ensurePaperFonts(content).then(
      () => { if (active) rerender(value => value + 1) },
      () => { if (active) setErrorKey(key) },
    )
    return () => { active = false }
  }, [content, ready, key, errorKey])
  // Static markup consumers have no layout engine or FontFaceSet. Keep their
  // semantic HTML available; the mounted browser path still waits above.
  if (typeof document === 'undefined') return children
  if (!ready && errorKey === key) return <p role="alert">试卷字体加载失败，请刷新重试。</p>
  // 等字体时也是灰块，不冒一行字（BUB-820）；那句只给读屏。用它的地方前面多半已经等过一段、画着灰块，所以不再数 300ms。
  if (!ready) return (
    <div role="status" aria-busy="true">
      <span className="visually-hidden">正在加载试卷字体</span>
      {waiting ?? <PaperGroupSkeleton />}
    </div>
  )
  return children
}
