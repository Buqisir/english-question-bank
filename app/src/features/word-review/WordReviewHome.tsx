import { ChevronRight, Sliders } from '../../icons'
import type { StudyCard, StudySession } from '../../services/wordReview.ts'
import { Button } from '../../shared-ui/Button.tsx'
import { DeskWordCards } from '../../shared-ui/deskObjects/DeskObjects.tsx'
import { Notice } from '../../shared-ui/Notice.tsx'
import { GlossText } from '../../shared-ui/ReviewCard.tsx'
import { Row, RowChevron, RowList } from '../../shared-ui/Row.tsx'
import { UnitTrack, type UnitMark } from '../../shared-ui/UnitTrack.tsx'
import { GROUP_SIZE } from './studyPlan.ts'
import { COURSE_BOOK, FEWER, minutesText, newWordMinutes, reviewMinutes } from './studyText.ts'
import { ipaOf } from './wordPlayer.ts'

const MODE = { auto: '自动换题型', choice: '都用选择', self: '都用自评' } as const
const number = new Intl.NumberFormat('zh-CN')

/** 一本书的进度：会了、在学、没学过，按比例画成一条；有一个也看得见。 */
function shareOf({ learned, known, total }: StudySession['bookProgress']): UnitMark[] {
  const cells = Math.min(total, 100)
  const part = (count: number) => count ? Math.max(1, Math.round(count / total * cells)) : 0
  const [right, wrong] = [part(known), part(learned - known)]
  return [...Array(right).fill('right'), ...Array(wrong).fill('wrong'), ...Array(Math.max(0, cells - right - wrong)).fill('new')]
}

function BookRow({ title, progress, onOpen }: { title: string; progress: StudySession['bookProgress']; onOpen: () => void }) {
  return <Row className="word-study-book" padding="home" action={{ kind: 'button', label: `${title}，打开背词设置`, onClick: onOpen }}>
    <div><b>{title}</b>
      {progress.total > 0 && <UnitTrack marks={shareOf(progress)} />}
      <span>{progress.total ? `会了 ${number.format(progress.known)} · 在学 ${number.format(progress.learned - progress.known)} · 共 ${number.format(progress.total)}` : '还没有收词'}</span></div>
    <RowChevron />
  </Row>
}

/** 「再看一眼」：这一轮答错过的词。 */
export function MissedWords({ cards }: { cards: readonly StudyCard[] }) {
  if (!cards.length) return null
  // 有的有图有的没有：没图的把那一格空着，字对得齐。
  const pictured = cards.some(card => card.image)
  return <section className="lphone-section" aria-labelledby="word-study-missed">
    <header><h3 id="word-study-missed">再看一眼</h3></header>
    <RowList>{cards.map(card => <Row key={card.senseKey} padding="home" className="word-study-missed">
      {card.image ? <img src={card.image.src} alt="" /> : pictured && <i aria-hidden="true" />}
      <div><b lang="en">{card.headword}</b><span><GlossText text={card.gloss} /></span></div>
    </Row>)}</RowList>
  </section>
}

export function WordReviewHome({ session, missed, unsent, moreState, onStart, onMore, onSettings }: {
  session: StudySession
  missed: readonly StudyCard[]
  unsent: number
  moreState: 'idle' | 'busy' | 'failed'
  onStart: (reviews: readonly StudyCard[], newWords: readonly StudyCard[]) => void
  /** 今天的做完了，再学一组。 */
  onMore: () => void
  onSettings: () => void
}) {
  const { reviews, newWords, mode, prefs, tomorrow } = session
  const nothing = !prefs.books.length && !prefs.autoFromNotebook
  const done = !reviews.length && !newWords.length
  const back = mode === 'back'
  const onTop = newWords[0] ?? reviews[0] ?? missed[0]
  const group = newWords.slice(0, GROUP_SIZE)
  const few = reviews.slice(0, FEWER)

  let title = '今天背词'
  let text: React.ReactNode
  if (nothing) text = '还没选要背的词。'
  else if (done) {
    title = session.doneToday.reviewed + session.doneToday.learned ? '今天背完了' : '今天没有要背的词'
    text = tomorrow?.count ? `明天大约 ${tomorrow.count} 个，${tomorrow.minutes} 分钟。` : null
  } else if (back) text = <>先把最容易捡回来的 {reviews.length} 个过一遍，{minutesText(session.estimateMinutes)}。<br />新词等这些稳了再加。</>
  else text = <>{[reviews.length && `复习 ${reviews.length} 个`, newWords.length && `新词 ${newWords.length} 个`].filter(Boolean).join('，')}<br />{minutesText(session.estimateMinutes)}</>

  const tiles = back
    ? [reviews.length > FEWER && { title: '少来一点', text: `先过 ${few.length} 个，${minutesText(reviewMinutes(session, few.length))}`, start: () => onStart(few, []) }]
    : reviews.length && newWords.length ? [
      { title: '只复习', text: `${reviews.length} 个，${minutesText(reviewMinutes(session))}`, start: () => onStart(reviews, []) },
      { title: '只学新词', text: `一次 ${group.length} 个，${minutesText(newWordMinutes(group.length))}`, start: () => onStart([], group) },
    ] : []

  return <div className="lphone word-study-home">
    <h1>獭獭背词</h1>
    <section className="lphone-today" aria-labelledby="word-study-today">
      <div className="lphone-today-text"><h3 id="word-study-today">{title}</h3>{text && <p>{text}</p>}</div>
      {onTop && <DeskWordCards word={onTop.headword} ipa={ipaOf(onTop, prefs.accent)} layers={3} />}
      {nothing ? <Button tone="primary" size="pill" onClick={onSettings}>选要背的词</Button>
        : !done ? <Button tone="primary" size="pill" onClick={() => onStart(reviews, newWords)}>开始背</Button>
          : !back && <Button tone="strong" size="pill" busy={moreState === 'busy'} onClick={onMore}>再学 {GROUP_SIZE} 个新词</Button>}
    </section>
    {moreState === 'failed' && <Notice kind="error">新词没取到，联网后再点一次</Notice>}
    {unsent > 0 && <Notice kind="info">{`还有 ${unsent} 条没传上，联网后自动补传`}</Notice>}
    {tiles.some(Boolean) && <div className="lphone-pair">{tiles.map(tile => tile && <button key={tile.title} type="button" className="lphone-tile" onClick={tile.start}><b>{tile.title}</b><span>{tile.text}</span></button>)}</div>}
    {done && <MissedWords cards={missed} />}
    {!nothing && <section className="lphone-section" aria-labelledby="word-study-books">
      <header><h3 id="word-study-books">在背的词</h3></header>
      <RowList aria-label="在背的词">
        {prefs.books.includes(COURSE_BOOK) && <BookRow title="高中课标词" progress={session.bookProgress} onOpen={onSettings} />}
        {prefs.autoFromNotebook && <BookRow title="我的生词本" progress={session.notebookProgress} onOpen={onSettings} />}
      </RowList>
    </section>}
    <button type="button" className="lphone-tile word-study-settings-tile" onClick={onSettings}><Sliders size={20} aria-hidden="true" />
      <b>背词设置</b><span>每天约 {prefs.dailyMinutes} 分钟 · {MODE[prefs.checkMode]} · {prefs.accent === 'uk' ? '英音' : '美音'}</span><ChevronRight size={16} aria-hidden="true" /></button>
  </div>
}
