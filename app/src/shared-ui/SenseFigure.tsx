import './senseFigure.css'

/**
 * 义项配图（BUB-519：词典和背词共用一套词图，图挂在义项上）。
 *
 * 一张黑白线稿 + 它的图注：图注是为这张图写的例句（Owner 批过），目标词加粗；下面一行中文。
 * 图注和图永远配套，真题例句不放这里，由页面在下面另列。图的意思读屏从 alt 拿；没有 alt 时读图注。
 * 尺寸按容器：词条页义项旁约 160 宽，手机上放在释义下面。
 * sourceNote 是图注位最上面的一行小字，说明图不是这个词自己的（派生词借词根的图：「词根 produce + -er」）。
 */
export type SenseFigureProps = {
  src: string
  alt?: string | null
  width?: number | null
  height?: number | null
  caption?: { english: string; chinese: string; highlight?: string | null } | null
  sourceNote?: string | null
  size?: 'sm' | 'md'
  className?: string
}

function boldTarget(english: string, highlight?: string | null) {
  if (!highlight) return english
  const at = english.toLowerCase().indexOf(highlight.toLowerCase())
  if (at < 0) return english
  return <>{english.slice(0, at)}<strong>{english.slice(at, at + highlight.length)}</strong>{english.slice(at + highlight.length)}</>
}

export function SenseFigure({ src, alt, width, height, caption, sourceNote, size = 'md', className }: SenseFigureProps) {
  return (
    <figure className={`eqb-sense-figure eqb-sense-figure--${size}${className ? ` ${className}` : ''}`}>
      <img src={src} alt={alt ?? caption?.english ?? ''} width={width ?? undefined} height={height ?? undefined}
        loading="lazy" decoding="async" draggable={false} />
      {(caption || sourceNote) && <figcaption>
        {sourceNote && <span className="eqb-sense-figure-source">{sourceNote}</span>}
        {caption && <span lang="en">{boldTarget(caption.english, caption.highlight)}</span>}
        {caption && <span>{caption.chinese}</span>}
      </figcaption>}
    </figure>
  )
}
