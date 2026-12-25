import { useState, type CSSProperties, type ReactNode } from 'react'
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
export type ReviewCardPicture = { src: string; alt: string; en: string | null; zh: string | null; target: { start: number; end: number } | null }
export type ReviewCardSentence = { en: string; zh?: string | null; target: { start: number; end: number } }
export type ReviewCardPlayback = { play: () => void; state: AudioIconState }

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** 挖空的几处：目标词，加上同一句别处的同一个词，免得把答案写出来。 */
function blanksOf(text: string, target: { start: number; end: number } | null, headword: string) {
  const forms = [...new Set([target ? text.slice(target.start, target.end) : headword, headword])].sort((a, b) => b.length - a.length)
  const same = [...text.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])(?:${forms.map(escape).join('|')})(?![\\p{L}\\p{N}])`, 'giu'))]
    .map(match => ({ start: match.index, end: match.index + match[0].length }))
  return merge(target ? [target, ...same] : same)
}

const zhWords = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh', { granularity: 'word' }) : null

/** 词和词之间才能折行（样式里 keep-all 挡住别处；标点后面照常能折）。 */
function byWord(text: string): ReactNode[] {
  if (!zhWords) return [text]
  const parts: ReactNode[] = []
  let word = false
  for (const { segment, index, isWordLike } of zhWords.segment(text)) {
    if (word && isWordLike) parts.push(<wbr key={index} />)
    parts.push(segment)
    word = isWordLike === true
  }
  return parts
}

/**
 * 释义：括号外的「；」隔开的每一项是一整块，一行放不下先整项换行，还放不下才在项内按词折，不把一个词拆成两行。
 * lead 是词性这类要和第一项待在一起的。
 */
export function GlossText({ text, lead }: { text: string; lead?: ReactNode }) {
  const items: string[] = []
  let depth = 0
  let from = 0
  for (let at = 0; at < text.length; at += 1) {
    if (/[（(]/u.test(text[at])) depth += 1
    else if (/[）)]/u.test(text[at])) depth = Math.max(0, depth - 1)
    else if (text[at] === '；' && !depth) { items.push(text.slice(from, at + 1)); from = at + 1 }
  }
  if (from < text.length) items.push(text.slice(from))
  return <>{items.map((item, index) => <span key={index} className="eqb-gloss-item">{index === 0 && lead}{byWord(item)}</span>)}</>
}

/** 规则变形的词尾（inspired 的 ed），和短语剩下的词（figured out 的 d out）：填进去的是原形，词尾印在空后面才读得通。去 e、双写、变 y 的不拆。 */
function endingOf(form: string, headword: string) {
  const ending = form.toLowerCase().startsWith(headword.toLowerCase()) ? form.slice(headword.length) : ''
  return /^(?:s|es|d|ed|ing|r|er|st|est|['’]s)?(?: \p{L}+)*$/iu.test(ending) ? ending : ''
}

export function StudySentence({ text, places, blank, headword = '', hidden }: { text: string; places: readonly { start: number; end: number }[]; blank?: boolean; headword?: string; hidden?: boolean }) {
  // 只剩半边引号的句子，缺的那半只在这里画，位置不用挪（BUB-572）。
  const quotes = missingQuotes(text)
  const parts: ReactNode[] = []
  let from = 0
  for (const { start, end } of places) {
    const ending = blank && endingOf(text.slice(start, end), headword)
    parts.push(text.slice(from, start), blank
      ? <span key={start} className="eqb-review-card-gap"><span className="eqb-review-card-blank" role="img" aria-label="空格" />
        {ending && <span className="eqb-review-card-ending">{ending}</span>}</span>
      : <strong key={start} className="eqb-review-card-target">{text.slice(start, end)}</strong>)
    from = end
  }
  return <p className="eqb-review-card-sentence" lang="en" aria-hidden={hidden}>{quotes.before}{parts}{text.slice(from)}{quotes.after}</p>
}

/** 填词的句子。填上以后把挖空的那句藏在底下占着位置：填的词比空短，句子少一行，图也不跟着跳。 */
function FillSentence({ text, target, headword, filled }: { text: string; target: { start: number; end: number } | null; headword: string; filled: boolean }) {
  const blank = blanksOf(text, target, headword)
  if (!filled) return <StudySentence text={text} places={blank} blank headword={headword} />
  return <div className="eqb-review-card-filled">
    <StudySentence text={text} places={target ? [target] : []} />
    <StudySentence text={text} places={blank} blank headword={headword} hidden />
  </div>
}

function Picture({ picture, headword, blank = false, filled = false }: { picture: ReviewCardPicture; headword: string; blank?: boolean; filled?: boolean }) {
  const [broken, setBroken] = useState(false)
  return <figure className="eqb-review-card-picture">
    {!broken && <img decoding="sync" src={picture.src} alt={blank && !filled ? '' : picture.alt} draggable={false} onError={() => setBroken(true)} />}
    {picture.en && <figcaption>
      {blank ? <FillSentence text={picture.en} target={picture.target} headword={headword} filled={filled} />
        : <StudySentence text={picture.en} places={picture.target ? [picture.target] : []} />}
      {picture.zh && <span>{picture.zh}</span>}
    </figcaption>}
  </figure>
}

export function ReviewCard({ face, headword, pos, ipa, gloss, picture, sentence, source, note, filled = false, gapLetters = 0, playback }: {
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
  /** 选项里最长的词几个字母：空按它留宽，填上不会多折一行。每个选项一样宽，看不出是哪个。 */
  gapLetters?: number
  /** 没有录音就不给，只写音标。 */
  playback?: ReviewCardPlayback
}) {
  if (face === 'blank') return <div className="eqb-review-card" data-face="blank" style={{ '--gap-letters': gapLetters } as CSSProperties}>
    {picture?.en ? <Picture picture={picture} headword={headword} blank filled={filled} />
      : sentence && <FillSentence text={sentence.en} target={sentence.target} headword={headword} filled={filled} />}
  </div>

  const head = <div className="eqb-review-card-head">
    <h1 lang="en" data-long={headword.length > 13 || undefined}>{headword}</h1>
    <PronunciationButton label="" ipa={ipa} playback={playback && { ...playback, label: `播放 ${headword}` }} />
  </div>
  if (face === 'front') return <div className="eqb-review-card" data-face="front">
    {head}
    {sentence ? <StudySentence text={sentence.en} places={[sentence.target]} />
      : picture?.en && <StudySentence text={picture.en} places={picture.target ? [picture.target] : []} />}
  </div>

  // 配图的句子就是真题那句时，只说一遍。
  const exam = sentence && sentence.en !== picture?.en ? sentence : null
  return <div className="eqb-review-card" data-face="back" data-plain={!picture || undefined}>
    {head}
    <p className="eqb-review-card-gloss"><GlossText text={gloss} lead={pos && <><i lang={/^[a-z]/u.test(pos) ? 'en' : undefined}>{pos}</i> </>} /></p>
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
