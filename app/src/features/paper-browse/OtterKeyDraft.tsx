// 样稿（BUB-739）：讲评栏空着时，獭獭和键合在一起的三种摆法。不进 main，正式版另写。
import { useEffect, useRef, useState } from 'react'
import { Button } from '../../shared-ui/Button.tsx'
import './otterKeyDraft.css'
import giveSvg from '../../../../design/brand-2026-10-13/mascot/scenes/body-give.svg?raw'
import pawsSvg from '../../../../design/brand-2026-10-13/mascot/scenes/body-give-paws.svg?raw'

const inner = (s: string) => s.replace(/<\/?svg[^>]*>/g, '')
const BODY = inner(giveSvg).replaceAll('givec', 'pb-otter-body')
  // 眼睛单独分出来，会眨一下
  .replace(/<circle cx="(251|459)" cy="152.8" r="17.9"\/>/g, '<circle class="eye" cx="$1" cy="152.8" r="17.9"/>')
const PAWS = inner(pawsSvg)
const LEFT_PAW = PAWS.replace(/M560[^Z]*Z/, '').replace(/M634[^Z]*Z/, '')
// 指着键的那只前臂：从右边胳膊肘伸到正中，圆手，伸出一根指头
const HAND = (fill: string) => `<g stroke="${fill}" fill="${fill}" stroke-linecap="round"><path fill="none" stroke-width="50" d="M424 868L372 944"/><ellipse cx="440" cy="836" rx="74" ry="60" transform="rotate(-36 440 836)"/></g>`
const POINT = `<g class="arm"><g transform="translate(5 16)">${HAND('#4FA189')}</g><path fill="none" stroke="#72BFA4" stroke-width="112" stroke-linecap="round" d="M604 650C612 736 540 792 466 822"/>${HAND('#72BFA4')}</g>`
const WATER = `<path d="M4 912C4 888 30 880 64 882Q94 874 124 882T184 882T244 882T304 882T364 882T424 882T484 882T544 882T604 882L646 882C680 880 706 890 706 906C706 924 672 930 632 930H74C28 930 4 928 4 912Z" fill="#DDF1E8"/>`
const Art = ({ box, art, className }: { box: string; art: string; className: string }) =>
  <svg className={className} viewBox={box} aria-hidden="true" dangerouslySetInnerHTML={{ __html: art }} />

// 鼠标停在卷面的哪一题上
function useHoveredQuestion(numberOf: (id: string) => number | null) {
  const [no, setNo] = useState<number | null>(null)
  const read = useRef(numberOf)
  useEffect(() => { read.current = numberOf })
  useEffect(() => {
    if (!window.matchMedia('(hover: hover)').matches) return
    const over = (e: PointerEvent) => {
      const el = (e.target as Element | null)?.closest?.('[data-canonical-question-id], [data-paper-question-id]')
      const id = el?.getAttribute('data-canonical-question-id') ?? el?.getAttribute('data-paper-question-id')
      setNo(id ? read.current(id) : null)
    }
    document.addEventListener('pointerover', over)
    return () => document.removeEventListener('pointerover', over)
  }, [])
  return no
}

export function OtterKeyDraft({ kind, title, onOpen, numberOf }: {
  kind: 'point' | 'hold' | 'peek'; title: string; onOpen: () => void; numberOf: (id: string) => number | null
}) {
  const hovered = useHoveredQuestion(numberOf)
  const spaced = `${/^[A-Za-z]/.test(title) ? ' ' : ''}${title}${/[A-Za-z]$/.test(title) ? ' ' : ''}`
  if (kind === 'hold') {
    const face = hovered ? `第 ${hovered} 题` : title
    return <div className="pb-otter-key pb-otter-key--hold">
      <div className="stage">
        <Art className="body" box="0 6 710 926" art={`<clipPath id="pb-otter-line"><path d="M0 0H710V912H0Z"/></clipPath><g clip-path="url(#pb-otter-line)">${BODY}</g>${WATER}`} />
        <button type="button" className="sign" aria-label={`看${spaced}的讲评`} onClick={onOpen}>
          <span className="sign-face" key={face}><b>{face}</b><span>{hovered ? '点一下就讲' : '看讲评'}</span></span>
        </button>
        <Art className="paws" box="0 6 710 926" art={PAWS} />
      </div>
      <p>点牌子，或者点卷面上的一道题。</p>
    </div>
  }
  if (kind === 'peek') return <div className="pb-otter-key pb-otter-key--peek">
    <div className="stage">
      <div className="behind"><Art className="body" box="0 6 710 520" art={BODY} /></div>
      <Button tone="strong" size="lg" className="ledge" onClick={onOpen}>{`看${spaced}的讲评`}</Button>
      <Art className="paws" box="0 0 288 60" art={'<g fill="#4FA189"><rect x="6" y="8" width="56" height="44" rx="22"/><rect x="226" y="8" width="56" height="44" rx="22"/></g><g fill="#72BFA4"><rect x="6" y="2" width="56" height="44" rx="22"/><rect x="226" y="2" width="56" height="44" rx="22"/></g><path d="M26 32V42M42 32V42M246 32V42M262 32V42" stroke="#4FA189" stroke-width="4" stroke-linecap="round"/>'} />
    </div>
    <p>也可以点卷面上的一道题。</p>
  </div>
  return <div className="pb-otter-key pb-otter-key--point">
    <div className="stage">
      <Art className="body" box="0 6 710 970" art={`<clipPath id="pb-otter-line"><path d="M0 0H710V912H0Z"/></clipPath><g clip-path="url(#pb-otter-line)">${BODY}${LEFT_PAW}</g>${WATER}${POINT}`} />
      <Button tone="primary" size="lg" onClick={onOpen}>{`看${spaced}的讲评`}</Button>
    </div>
    <p>也可以点卷面上的一道题。</p>
  </div>
}
