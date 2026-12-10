import { useEffect, useState } from 'react'
import { Button } from '../../shared-ui/Button.tsx'
import { Surface } from '../../shared-ui/Surface.tsx'
import { ArrowLeft, ArrowUp, ArrowDown, Volume, ChevronRight, ChevronDown, Translate } from '../../icons'
import './wordReview.css'

/**
 * 单词复习（原型，线程「做学生复习和多语言释义」，2026-12-10）。
 * 一张卡 = 一个义项 + 一句真题原句。认读卡：正面原句、目标词加粗，翻面看本文义；
 * 填空卡：原句挖掉目标词、给本文义和首字母，翻面核对。只有「忘了」「记得」两个键（FSRS Again / Good）。
 * 键盘沿用过生词：空格翻面，↑ 记得，↓ 忘了。
 */

export type GlossLang = 'zh-Hans' | 'en' | 'vi' | 'id' | 'es'

export type ReviewCardData = {
  id: string
  kind: 'recognize' | 'cloze'
  headword: string
  ipa: string
  pos: string
  sentence: string
  target: { start: number; end: number }
  source: string
  glosses: Partial<Record<GlossLang, string>>
  /** 两个键下面的小字：按下后多久再见。 */
  next: { again: string; good: string }
}

const LANG_LABEL: Record<GlossLang, string> = {
  'zh-Hans': '中文',
  en: 'English',
  vi: 'Tiếng Việt',
  id: 'Bahasa Indonesia',
  es: 'Español',
}

/** 复习页界面文字：默认中文；Owner 若同意「复习页跟随释义语言」，学生选越南语时这几行也换成越南语。 */
const UI = {
  zh: { back: '生词本', done: '完成', flip: '看释义', flipCloze: '看答案', again: '忘了', good: '记得', origin: '回原卷看这一句',
    doneTitle: (n: number) => `今天的 ${n} 张复习完了`, tomorrow: '明天', backToNotebook: '回生词本', space: '空格', inSentence: '本句' },
  vi: { back: 'Sổ từ', done: 'Xong', flip: 'Xem nghĩa', flipCloze: 'Xem đáp án', again: 'Quên', good: 'Nhớ', origin: 'Xem câu này trong đề',
    doneTitle: (n: number) => `Đã ôn xong ${n} thẻ hôm nay`, tomorrow: 'Ngày mai', backToNotebook: 'Về sổ từ', space: 'Space', inSentence: 'Trong câu' },
}
type UiLang = keyof typeof UI

/** 选的语言没有就退到英文简释，再退到中文；退了要标出来。 */
function pickGloss(card: ReviewCardData, lang: GlossLang): { text: string; lang: GlossLang; fallback: boolean } {
  for (const candidate of [lang, 'en', 'zh-Hans'] as GlossLang[]) {
    const text = card.glosses[candidate]
    if (text) return { text, lang: candidate, fallback: candidate !== lang }
  }
  return { text: '', lang, fallback: true }
}

function Sentence({ card, hidden }: { card: ReviewCardData; hidden: boolean }) {
  const before = card.sentence.slice(0, card.target.start)
  const word = card.sentence.slice(card.target.start, card.target.end)
  const after = card.sentence.slice(card.target.end)
  return (
    <p className="word-review-sentence" lang="en">
      {before}
      {hidden
        ? <span className="word-review-blank" aria-label={`空格，首字母 ${word[0]}`}>{word[0]}<span aria-hidden="true">{' _ _ _ _ _'}</span></span>
        : <strong className="word-review-target">{word}</strong>}
      {after}
    </p>
  )
}

export function WordReviewPage({
  cards,
  index,
  flipped: initialFlipped = false,
  lang,
  showChinese = false,
  done = false,
  uiLang = 'zh',
  onBack,
}: {
  cards: ReviewCardData[]
  index: number
  flipped?: boolean
  lang: GlossLang
  showChinese?: boolean
  done?: boolean
  uiLang?: UiLang
  onBack?: () => void
}) {
  const [position, setPosition] = useState(index)
  const [flipped, setFlipped] = useState(initialFlipped)
  const [finished, setFinished] = useState(done)
  const [tally, setTally] = useState({ good: done ? 9 : 0, again: done ? 3 : 0 })
  const card = cards[position]
  const t = UI[uiLang]

  const answer = (rating: 'good' | 'again') => {
    setTally((current) => ({ ...current, [rating]: current[rating] + 1 }))
    if (position + 1 >= cards.length) setFinished(true)
    else {
      setPosition(position + 1)
      setFlipped(false)
    }
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (finished) return
      if (event.key === ' ' && !flipped) { event.preventDefault(); setFlipped(true) }
      else if (event.key === 'ArrowUp' && flipped) { event.preventDefault(); answer('good') }
      else if (event.key === 'ArrowDown' && flipped) { event.preventDefault(); answer('again') }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const gloss = card ? pickGloss(card, lang) : null
  const total = done ? 12 : cards.length
  const shown = finished ? total : position + 1

  return (
    <div className="word-review-page">
      <header className="word-review-bar">
        <Button tone="quiet" icon={<ArrowLeft size={16} />} onClick={onBack}>{t.back}</Button>
        <span className="word-review-count" aria-live="polite">{finished ? t.done : `${shown} / ${total}`}</span>
        <Button tone="quiet" icon={<Translate size={16} />} aria-label={`释义语言：${LANG_LABEL[lang]}`} aria-haspopup="menu" className="word-review-lang">
          {LANG_LABEL[lang]}<ChevronDown size={14} />
        </Button>
      </header>
      <div className="word-review-progress" aria-hidden="true">
        <span style={{ width: `${(Math.min(finished ? total : position, total) / total) * 100}%` }} />
      </div>

      <main className="word-review-stage">
        {finished ? (
          <Surface as="section" variant="sheet" padding="md" className="word-review-card word-review-done" aria-label="今天复习完了">
            <p className="word-review-done-title">{t.doneTitle(total)}</p>
            <dl className="word-review-done-stats">
              <div><dt>{t.good}</dt><dd>{tally.good}</dd></div>
              <div><dt>{t.again}</dt><dd>{tally.again}</dd></div>
              <div><dt>{t.tomorrow}</dt><dd>8</dd></div>
            </dl>
            <div className="word-review-done-actions">
              <Button tone="primary" size="lg" onClick={onBack}>{t.backToNotebook}</Button>
            </div>
          </Surface>
        ) : card && gloss ? (
          <Surface as="article" variant="sheet" padding="md" className="word-review-card" aria-label={`第 ${shown} 张`} data-flipped={flipped ? '' : undefined}>
            {card.kind === 'cloze' ? (
              <p className="word-review-cue">
                <span lang={gloss.lang}>{gloss.text}</span>
                {gloss.fallback ? <span className="word-review-lang-tag">{LANG_LABEL[gloss.lang]}</span> : null}
              </p>
            ) : null}
            <Sentence card={card} hidden={card.kind === 'cloze' && !flipped} />
            <p className="word-review-source">{card.source}</p>

            {flipped ? (
              <div className="word-review-back">
                <div className="word-review-head">
                  <span className="word-review-headword" lang="en">{card.headword}</span>
                  {card.sentence.slice(card.target.start, card.target.end).toLowerCase() !== card.headword.toLowerCase()
                    ? <span className="word-review-form" lang="en">{t.inSentence} {card.sentence.slice(card.target.start, card.target.end)}</span> : null}
                  <Button tone="subtle" size="sm" icon={<Volume size={14} />} aria-label={`朗读 ${card.headword}`}>
                    <span lang="en-fonipa">{card.ipa}</span>
                  </Button>
                </div>
                <p className="word-review-gloss">
                  <span className="word-review-pos">{card.pos}</span>
                  <span lang={gloss.lang}>{gloss.text}</span>
                  {gloss.fallback ? <span className="word-review-lang-tag">{LANG_LABEL[gloss.lang]}</span> : null}
                </p>
                {lang !== 'en' && card.glosses.en && gloss.lang !== 'en'
                  ? <p className="word-review-gloss-en" lang="en">{card.glosses.en}</p> : null}
                {showChinese && lang !== 'zh-Hans' && gloss.lang !== 'zh-Hans' && card.glosses['zh-Hans']
                  ? <p className="word-review-gloss-zh" lang="zh-Hans">{card.glosses['zh-Hans']}</p> : null}
                <a className="word-review-origin" href="#origin">{t.origin}<ChevronRight size={14} /></a>
              </div>
            ) : null}
          </Surface>
        ) : null}
      </main>

      {!finished && card ? (
        <footer className="word-review-actions">
          {flipped ? (
            <>
              <Button tone="subtle" size="lg" className="word-review-again" onClick={() => answer('again')}>
                <span className="word-review-key-label">{t.again}<kbd aria-hidden="true"><ArrowDown size={12} /></kbd></span>
                <span className="word-review-next">{card.next.again}</span>
              </Button>
              <Button tone="primary" size="lg" className="word-review-good" onClick={() => answer('good')}>
                <span className="word-review-key-label">{t.good}<kbd aria-hidden="true"><ArrowUp size={12} /></kbd></span>
                <span className="word-review-next">{card.next.good}</span>
              </Button>
            </>
          ) : (
            <Button tone="primary" size="lg" className="word-review-flip" onClick={() => setFlipped(true)}>
              {card.kind === 'cloze' ? t.flipCloze : t.flip}<kbd aria-hidden="true">{t.space}</kbd>
            </Button>
          )}
        </footer>
      ) : null}
    </div>
  )
}
