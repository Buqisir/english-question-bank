import { useState, type ReactNode } from 'react'
import { missingQuotes } from '../../../shared/paper-dictionary/halfQuotes.mjs'
import type { AudioIconState } from '../icons/MotionIcons'
import { PronunciationButton } from './PronunciationButton.tsx'
import './reviewCard.css'

/**
 * 背词的卡面（共享组件，Owner 2026-12-24 点头换成这个样子，BUB-405）：直接铺在纸上，撑满题目那一块，不再是一张小卡。
 *
 * 三个面：
 * - front 正面：词、音标、一句话。
 * - blank 挖空：配图和它的句子，目标词挖掉；没有图就只有句子。
 * - back 答案面：词、音标、意思、配图、真题里的句子（或页面给的一句话 note）。
 *
 * 图的说明（alt）会说出意思，挖空时不写进页面。真题的句子没有中文，配图的句子有。
 * 图占剩下的高度，屏幕矮就缩；图没取到就不留空框。作答键不在卡里，由页面放在底边。
 */
export type ReviewCardPicture = { src: string; alt: string; en: string | null; zh: string | null; highlight: string | null }
export type ReviewCardSentence = { en: string; zh?: string | null; target: { start: number; end: number } }
export type ReviewCardPlayback = { play: () => void; state: AudioIconState }

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** 句子里要标出来（或挖掉）的几处。挖空时连词头一起挖，免得同一句别处把答案写出来。 */
function placesOf(text: string, words: readonly (string | null | undefined)[]) {
  const forms = [...new Set(words.filter((word): word is string => Boolean(word)))].sort((a, b) => b.length - a.length)
  if (!forms.length) return []
  return [...text.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])(?:${forms.map(escape).join('|')})(?![\\p{L}\\p{N}])`, 'giu'))]
    .map(match => ({ start: match.index, end: match.index + match[0].length }))
}

export function StudySentence({ text, places, blank }: { text: string; places: readonly { start: number; end: number }[]; blank?: boolean }) {
  // 只剩半边引号的句子，缺的那半只在这里画，位置不用挪（BUB-572）。
  const quotes = missingQuotes(text)
  const parts: ReactNode[] = []
  let from = 0
  for (const { start, end } of places) {
    parts.push(text.slice(from, start), blank
      ? <span key={start} className="eqb-review-card-blank" role="img" aria-label="空格" />
      : <strong key={start} className="eqb-review-card-target">{text.slice(start, end)}</strong>)
    from = end
  }
  return <p className="eqb-review-card-sentence" lang="en">{quotes.before}{parts}{text.slice(from)}{quotes.after}</p>
}

function Picture({ picture, headword, blank, filled }: { picture: ReviewCardPicture; headword: string; blank?: boolean; filled?: boolean }) {
  const [broken, setBroken] = useState(false)
  const places = picture.en ? placesOf(picture.en, blank && !filled ? [picture.highlight, headword] : [picture.highlight]) : []
  return <figure className="eqb-review-card-picture">
    {!broken && <img src={picture.src} alt={blank && !filled ? '' : picture.alt} draggable={false} onError={() => setBroken(true)} />}
    {picture.en && <figcaption>
      <StudySentence text={picture.en} places={places} blank={blank && !filled} />
      {picture.zh && <span>{picture.zh}</span>}
    </figcaption>}
  </figure>
}

export function ReviewCard({ face, headword, pos, ipa, gloss, picture, sentence, source, note, filled = false, playback }: {
  face: 'front' | 'blank' | 'back'
  headword: string
  pos?: string | null
  ipa: string | null
  gloss: string
  picture?: ReviewCardPicture | null
  /** 真题里的句子（正面、答案面，没有图时也拿来挖空）。 */
  sentence?: ReviewCardSentence | null
  /** 真题句子下面的出处，页面给。 */
  source?: ReactNode
  /** 答案面最下面的一句话，给了就不放真题句子（没有图时两样都放）。 */
  note?: ReactNode
  /** 挖空的那处填上（答对以后），别处不动。 */
  filled?: boolean
  /** 没有录音就不给，只写音标。 */
  playback?: ReviewCardPlayback
}) {
  if (face === 'blank') return <div className="eqb-review-card" data-face="blank">
    {picture?.en ? <Picture picture={picture} headword={headword} blank filled={filled} />
      : sentence && <StudySentence text={sentence.en} blank={!filled} places={filled ? [sentence.target] : merge([sentence.target, ...placesOf(sentence.en, [sentence.en.slice(sentence.target.start, sentence.target.end), headword])])} />}
  </div>

  const head = <div className="eqb-review-card-head">
    <h1 lang="en" data-long={headword.length > 13 || undefined}>{headword}</h1>
    <PronunciationButton label="" ipa={ipa} playback={playback && { ...playback, label: `播放 ${headword}` }} />
  </div>
  if (face === 'front') return <div className="eqb-review-card" data-face="front">
    {head}
    {sentence ? <StudySentence text={sentence.en} places={[sentence.target]} />
      : picture?.en && <StudySentence text={picture.en} places={placesOf(picture.en, [picture.highlight])} />}
  </div>

  // 配图的句子就是真题那句时，只说一遍。
  const exam = sentence && sentence.en !== picture?.en ? sentence : null
  return <div className="eqb-review-card" data-face="back" data-plain={!picture || undefined}>
    {head}
    <p className="eqb-review-card-gloss">{pos && <i lang={/^[a-z]/u.test(pos) ? 'en' : undefined}>{pos}</i>} {gloss}</p>
    {picture && <Picture picture={picture} headword={headword} />}
    {exam && (!note || !picture) && <section className="eqb-review-card-exam" aria-label="真题里的句子">
      <StudySentence text={exam.en} places={[exam.target]} />
      {exam.zh && <span>{exam.zh}</span>}
      {source}
    </section>}
    {note && <p className="eqb-review-card-note">{note}</p>}
  </div>
}

/** 几处位置按先后排好，重叠的并成一处。 */
function merge(places: { start: number; end: number }[]) {
  const out: { start: number; end: number }[] = []
  for (const place of [...places].sort((a, b) => a.start - b.start)) {
    const last = out.at(-1)
    if (last && place.start < last.end) last.end = Math.max(last.end, place.end)
    else out.push({ ...place })
  }
  return out
}
