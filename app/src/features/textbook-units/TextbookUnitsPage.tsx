/**
 * 教材单元（BUB-385，单元包规格 https://claude.ai/artifact/EP29cVopCvSpShFxQKG2G6）。
 *
 * 两层：目录（按册分组的单元列表）→ 单元页。单元页内容按段切：单词（按高考价值排序，点开看语境句）·
 * 练一练（原句挖空 / 给原形填形式 / 给中文写英文）· 听力里怎么读 · 本单元语法 · 话题配套。
 * 数据全部来自预制好的单元包（运行时不调模型），服务器已按句子来源卷的可见性滤过。
 *
 * 调研（线程回复里列了链接）：Kolibri 的「年级 > 学科 > 单元」话题树，一屏一层不做深树；
 * LibreLingo 的 skill 前一段单元信息、练法按题型分；Open edX 学习页的上一单元 / 下一单元；
 * Lute v3 一词一行、点开才看它出现过的句子（默认不把 46 个词 × 3 句铺满一屏）。
 * 不照搬的：悬停小词典（手机没有悬停）、按个人记录算已学（第一版按教材进度）、常驻左侧大纲栏（手机占地）。
 * 只用现有共享组件：Surface、Row、ChipToggle、Chip、FrequencyBadge、SourceLine、Button、TextField、Notice、EmptyState。
 */
import { useEffect, useId, useMemo, useState, type ReactNode } from 'react'
import { ArrowLeft, ArrowRight, Pause, Play, RotateCcw } from '../../icons'
import { Button, ButtonLink } from '../../shared-ui/Button'
import { Chip, ChipToggle } from '../../shared-ui/Chip'
import { EmptyState } from '../../shared-ui/EmptyState'
import { TextField } from '../../shared-ui/Field'
import { FrequencyBadge } from '../../shared-ui/FrequencyBadge'
import { Notice } from '../../shared-ui/Notice'
import { Row, RowList } from '../../shared-ui/Row'
import { Skeleton, SkeletonGate } from '../../shared-ui/Skeleton'
import { SourceLine, SourceLineList } from '../../shared-ui/SourceLine'
import { StickyActionBar } from '../../shared-ui/StickyActionBar'
import { Toast } from '../../shared-ui/Toast'
import { UnitPracticeDialog, type UnitPracticeDone } from '../unit-pack/UnitPracticeDialog'
import { errorText } from '../shared/errorCopy'
import {
  checkGrammarItem, fetchUnitCatalog, fetchUnitGrammarItems, fetchUnitPack,
  type GrammarItem, type PackSentence, type PackTopicPick, type PackWord, type UnitCatalogEntry, type UnitPack,
} from './api'
import { groupHref, groupLabel, matchesAnswer, notedText, sentenceHref, sentencePieces, sourceLabel, wordGloss as gloss } from './sentence'
import { resolvePracticeEntry, selectPracticeEntries, type PracticeType, type ResolvedPracticeEntry } from '../../../../shared/unit-pack/practice.mjs'
import { listeningItemKey, useSentencePlayer } from './useSentencePlayer'
import './textbookUnits.css'

const TEXTBOOK_VIEW = 'textbook'

type Part = 'words' | 'practice' | 'listening' | 'grammar' | 'topics'
const PARTS: Part[] = ['words', 'practice', 'listening', 'grammar', 'topics']
const PART_LABELS: Record<Part, string> = { words: '单词', practice: '练一练', listening: '听力里怎么读', grammar: '本单元语法', topics: '话题配套' }

type Navigate = (unitKey: string | null) => void

/** 一键出纸做好草稿卷之后：刷新顶栏的草稿卷数、打开草稿卷。 */
type DraftHooks = { onDraftChanged?: () => void; onOpenDraft?: (draftPaperId: string) => void }

const unitHref = (unitKey: string | null) => `?${new URLSearchParams(unitKey ? { view: TEXTBOOK_VIEW, unit: unitKey } : { view: TEXTBOOK_VIEW })}`

/** 站内跳转：普通左键走 onNavigate，中键和带修饰键的点交给浏览器。 */
function linkClick(go: () => void) {
  return (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    go()
  }
}

function readPart(): Part {
  const part = new URLSearchParams(window.location.search).get('part') as Part | null
  return part && PARTS.includes(part) ? part : 'words'
}

function writePart(part: Part) {
  const url = new URL(window.location.href)
  if (part === 'words') url.searchParams.delete('part')
  else url.searchParams.set('part', part)
  window.history.replaceState(window.history.state, '', url)
}

export function TextbookUnitsPage({ unitKey, onNavigate, onDraftChanged, onOpenDraft }: { unitKey: string | null; onNavigate: Navigate } & DraftHooks) {
  const [catalog, setCatalog] = useState<UnitCatalogEntry[] | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    fetchUnitCatalog(controller.signal).then(units => { setCatalog(units); setError('') })
      .catch((reason: unknown) => { if (!controller.signal.aborted) setError(errorText(reason, { subject: '教材单元' })) })
    return () => controller.abort()
  }, [attempt])

  if (unitKey) return <UnitView key={unitKey} unitKey={unitKey} catalog={catalog} onNavigate={onNavigate} onDraftChanged={onDraftChanged} onOpenDraft={onOpenDraft} />
  return (
    <div className="textbook-units">
      <header className="textbook-units-head">
        <h1>教材单元</h1>
        <p>人教版 2019 · 按教材顺序</p>
      </header>
      {error && <Notice kind="error" detail={error} action={{ label: '重试', onClick: () => { setError(''); setAttempt(value => value + 1) } }}>教材单元没读到</Notice>}
      {!error && (
        <SkeletonGate pending={!catalog} label="教材单元加载中" skeleton={<Skeleton height={240} />}>
          {catalog && catalog.length === 0 && <EmptyState otter="otter-sit">还没有做好的单元。</EmptyState>}
          {catalog && <Catalog units={catalog} onNavigate={onNavigate} />}
        </SkeletonGate>
      )}
    </div>
  )
}

function Catalog({ units, onNavigate }: { units: UnitCatalogEntry[]; onNavigate: Navigate }) {
  const books = useMemo(() => {
    const map = new Map<string, { book: string; units: UnitCatalogEntry[] }>()
    for (const unit of units) {
      const entry = map.get(unit.bookKey) ?? { book: unit.book, units: [] }
      entry.units.push(unit)
      map.set(unit.bookKey, entry)
    }
    return [...map.entries()]
  }, [units])
  return (
    <div className="textbook-books">
      {books.map(([bookKey, { book, units: list }]) => (
        <section key={bookKey} className="textbook-book" aria-labelledby={`book-${bookKey}`}>
          <h2 id={`book-${bookKey}`}>{book}</h2>
          <RowList>
            {list.map(unit => (
              <Row key={unit.unitKey} padding="home" className="textbook-unit-row"
                action={{ kind: 'link', label: `${unit.unit} ${unit.title}`, href: unitHref(unit.unitKey), onNavigate: () => onNavigate(unit.unitKey) }}>
                <span className="textbook-unit-name">
                  <span className="textbook-unit-no">{unit.unit.toLowerCase() !== unit.title.toLowerCase() ? unit.unit : ''}</span>
                  <span lang="en">{unit.title}</span>
                </span>
                {unit.structure && <span className="textbook-unit-structure" lang="en">{unit.structure}</span>}
                <span className="textbook-unit-count">{unit.words} 词</span>
              </Row>
            ))}
          </RowList>
        </section>
      ))}
    </div>
  )
}

function UnitView({ unitKey, catalog, onNavigate, onDraftChanged, onOpenDraft }: { unitKey: string; catalog: UnitCatalogEntry[] | null; onNavigate: Navigate } & DraftHooks) {
  const [pack, setPack] = useState<UnitPack | null>(null)
  // 一键出纸（BUB-386）：勾选面板 + 做好后的提示。
  const [sheetOpen, setSheetOpen] = useState(false)
  const [made, setMade] = useState<(UnitPracticeDone & { token: number }) | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [part, setPart] = useState<Part>(readPart)
  useEffect(() => {
    const controller = new AbortController()
    fetchUnitPack(unitKey, controller.signal).then(result => { setPack(result); setError('') })
      .catch((reason: unknown) => { if (!controller.signal.aborted) setError(errorText(reason, { subject: '这个单元' })) })
    return () => controller.abort()
  }, [unitKey, attempt])

  const index = catalog?.findIndex(unit => unit.unitKey === unitKey) ?? -1
  const previous = index > 0 ? catalog?.[index - 1] : null
  const next = index >= 0 ? catalog?.[index + 1] : null
  const counts = pack && {
    words: pack.words.length,
    listening: pack.listening?.items.length ?? 0,
  }
  const choose = (value: Part) => { setPart(value); writePart(value) }

  return (
    <div className="textbook-units">
      <header className="textbook-unit-head">
        <a className="textbook-unit-crumb" href={unitHref(null)} onClick={linkClick(() => onNavigate(null))}>
          {pack ? `${pack.unit.book} · ${pack.unit.unit}` : '教材单元'}
        </a>
        <h1 lang="en">{pack?.unit.title ?? ' '}</h1>
        {pack?.unit.structure && <p className="textbook-unit-grammar">语法：<span lang="en">{pack.unit.structure}</span></p>}
      </header>
      {error && <Notice kind="error" detail={error} action={{ label: '重试', onClick: () => { setError(''); setAttempt(value => value + 1) } }}>这个单元没读到</Notice>}
      {!error && (
        <SkeletonGate pending={!pack} label="单元加载中" skeleton={<Skeleton height={320} />}>
          {pack && (
            <>
              <div className="textbook-parts" role="group" aria-label="单元内容">
                {PARTS.map(value => (
                  <ChipToggle key={value} pressed={part === value} onClick={() => choose(value)}>
                    {PART_LABELS[value]}{value === 'words' && counts ? ` ${counts.words}` : ''}{value === 'listening' && counts?.listening ? ` ${counts.listening}` : ''}
                  </ChipToggle>
                ))}
              </div>
              <section className="textbook-part" aria-label={PART_LABELS[part]}>
                {part === 'words' && <WordsPart words={pack.words} />}
                {part === 'practice' && <PracticePart pack={pack} />}
                {part === 'listening' && <ListeningPart pack={pack} />}
                {part === 'grammar' && <GrammarPart pack={pack} />}
                {part === 'topics' && <TopicsPart pack={pack} />}
              </section>
            </>
          )}
        </SkeletonGate>
      )}
      {pack && (
        <StickyActionBar stick="narrow" className="textbook-unit-actions" role="toolbar" aria-label="出纸">
          <span className="textbook-unit-actions-text">按本单元的词出一页练习，打印给学生</span>
          <Button tone="primary" onClick={() => setSheetOpen(true)}>出一页练习</Button>
        </StickyActionBar>
      )}
      {pack && (
        <UnitPracticeDialog open={sheetOpen} unitKey={unitKey} pack={pack} onClose={() => setSheetOpen(false)}
          onDone={result => {
            setSheetOpen(false)
            setMade({ ...result, token: Date.now() })
            onDraftChanged?.()
          }} />
      )}
      <Toast kind="success" message={made ? `${made.target === 'new' ? '已做成草稿卷' : '已放进草稿卷'} · 单元词汇练习 ${made.picked} 道` : null}
        token={made?.token} duration={6000} onClose={() => setMade(null)}
        action={made && onOpenDraft ? { label: '去草稿卷', onClick: () => onOpenDraft(made.draftPaperId) } : undefined} />
      {(previous || next) && (
        <nav className="textbook-unit-pager" aria-label="上一单元和下一单元">
          {previous ? <ButtonLink size="sm" icon={<ArrowLeft size={16} />} href={unitHref(previous.unitKey)} onClick={linkClick(() => onNavigate(previous.unitKey))}>
            <span>{previous.unit} <span lang="en">{previous.title}</span></span></ButtonLink> : <span />}
          {next && <ButtonLink size="sm" className="textbook-unit-next" href={unitHref(next.unitKey)} onClick={linkClick(() => onNavigate(next.unitKey))}>
            {next.bookKey !== pack?.unit.bookKey ? `${next.book} · ` : ''}<span>{next.unit} <span lang="en">{next.title}</span></span> <ArrowRight size={16} aria-hidden="true" /></ButtonLink>}
        </nav>
      )}
    </div>
  )
}

/* ── 单词 ─────────────────────────────────────────── */

function WordsPart({ words }: { words: PackWord[] }) {
  const [open, setOpen] = useState<string | null>(null)
  const panelBase = useId()
  if (!words.length) return <p className="textbook-muted">这个单元没有词。</p>
  return (
    <RowList className="textbook-words">
      {words.map((word, index) => {
        const expanded = open === word.key
        const panelId = `${panelBase}-${index}`
        const polysemous = Boolean(word.freq?.polysemous)
        return (
          <li key={word.key} className="textbook-word">
            <Row as="div" padding="home" className="textbook-word-row"
              action={{ kind: 'button', label: `${word.headword}，${expanded ? '收起' : '看语境句'}`, expanded, controls: panelId, onClick: () => setOpen(expanded ? null : word.key) }}>
              <span className="textbook-word-head">
                <span className="textbook-word-text" lang="en">{word.headword}</span>
                {gloss(word) && <span className="textbook-word-gloss">{gloss(word)}</span>}
              </span>
              <span className="textbook-word-meta">
                {polysemous && <Chip>熟词多义</Chip>}
                {untested(word) ? <Chip>真题未考</Chip> : <FrequencyBadge gaokao={word.freq!.gaokao} mock={word.freq!.mock} />}
              </span>
            </Row>
            {expanded && <WordPanel id={panelId} word={word} />}
          </li>
        )
      })}
    </RowList>
  )
}

/** 高考真题里没考过（包标了 untested，或真题次数是 0）。包里没给句子就只有教材释义；给了模拟卷句子就标来源照出。 */
const untested = (word: PackWord) => Boolean(word.untested) || !word.freq || word.freq.gaokao === 0

function WordPanel({ id, word }: { id: string; word: PackWord }) {
  const senses = (word.freq?.senses ?? []).filter(sense => sense.gaokao > 0)
  const notTested = untested(word)
  return (
    <div id={id} className="textbook-word-panel">
      {senses.length > 1 && (
        <p className="textbook-senses">
          <span className="textbook-muted">真题里的义项：</span>
          {senses.map(sense => <span key={sense.senseId} className="textbook-sense">{sense.pos} {sense.glossZh} <small>{Math.round(sense.share * 100)}%</small></span>)}
        </p>
      )}
      {notTested && <p className="textbook-muted">高考真题里还没考过，先记教材释义{word.contexts.length ? '；下面是模拟卷里的句子' : ''}。</p>}
      {!notTested && word.contexts.length === 0 && <p className="textbook-muted">真题里出现过，但还没有适合这个进度的句子。</p>}
      {word.contexts.length > 0 && <SourceLineList label={`${word.headword} 的语境句`}>
        {word.contexts.map(context => <ContextLine key={context.sid} sentence={context} />)}
      </SourceLineList>}
    </div>
  )
}

function ContextLine({ sentence }: { sentence: PackSentence }) {
  const { text, span } = notedText(sentence)
  const adapted = sentence.level === 'adapted' || sentence.label === '改编'
  const mock = sentence.source.tier === 'mock'
  const hints = sentence.hints ?? []
  const extra = (adapted && sentence.original) || hints.length > 0
  return (
    <SourceLine layout="sentence" lang="en" text={text} span={span} label={sourceLabel(sentence.source)} href={sentenceHref(sentence)}
      tag={adapted ? <Chip>改编</Chip> : mock ? <Chip>模拟卷</Chip> : undefined}
      actions={extra ? (
        <span className="textbook-context-extra">
          {adapted && sentence.original && <span className="textbook-original">原句：<span lang="en">{sentence.original.text}</span></span>}
          {hints.map(hint => <span key={`${hint.start}`} className="textbook-hint"><span lang="en">{hint.surface}</span> = <span lang="en">{hint.base}</span> + {hint.affix}</span>)}
        </span>
      ) : undefined} />
  )
}

/* ── 练一练 ───────────────────────────────────────── */

const DRILL_LABELS: Record<PracticeType, string> = { blank: '原句挖空', form: '给原形填形式', zh: '给中文写英文' }
const DRILL_GROUP = 10

/** 挖空处写什么：挖空给首字母（短语每个词一个），变形在空后括号给原形，中译同挖空。 */
function blankText(entry: ResolvedPracticeEntry) {
  if (entry.type === 'form') return `______ (${entry.base ?? ''})`
  return entry.firstLetters.map(letter => `${letter}______`).join(' ')
}

/**
 * 一组题：和一键出纸同一个选题函数（shared/unit-pack/practice.mjs）。每个词条组先出一道（短语和中心词算一组），
 * 「换一组」时排除已经出过的句子；都出过一遍了就从头再来。
 */
function drillGroup(pack: UnitPack, type: PracticeType, shown: Set<string>): ResolvedPracticeEntry[] {
  let { entries } = selectPracticeEntries(pack, { counts: { [type]: DRILL_GROUP }, onePage: false, exclude: shown })
  if (!entries.length && shown.size) {
    shown.clear()
    entries = selectPracticeEntries(pack, { counts: { [type]: DRILL_GROUP }, onePage: false }).entries
  }
  return entries.map(entry => resolvePracticeEntry(pack, entry)).filter((entry): entry is ResolvedPracticeEntry => Boolean(entry))
}

function PracticePart({ pack }: { pack: UnitPack }) {
  const [drill, setDrill] = useState<PracticeType>('blank')
  const [round, setRound] = useState(0)
  const [shown] = useState(() => ({ blank: new Set<string>(), form: new Set<string>(), zh: new Set<string>() }))
  // 一组定下来以后不随重画变；换练法或点「换一组」才重选（round 变）。
  const items = useMemo(() => {
    const group = drillGroup(pack, drill, shown[drill])
    for (const entry of group) shown[drill].add(entry.sid)
    return group
    // round 只用来触发重选。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pack, drill, round, shown])
  return (
    <div className="textbook-practice">
      <div className="textbook-drills" role="group" aria-label="练法">
        {(Object.keys(DRILL_LABELS) as PracticeType[]).map(value => (
          <ChipToggle key={value} pressed={drill === value} onClick={() => { if (value !== drill) setDrill(value) }}>
            {DRILL_LABELS[value]}
          </ChipToggle>
        ))}
      </div>
      {items.length === 0 && <p className="textbook-muted">这个单元暂时没有这种题。</p>}
      {items.length > 0 && (
        <ol className="textbook-drill-list" key={`${drill}-${round}`}>
          {items.map(item => <DrillCard key={`${item.type}|${item.sid}`} item={item} />)}
        </ol>
      )}
      {items.length > 0 && <Button size="sm" icon={<RotateCcw size={16} />} onClick={() => setRound(value => value + 1)}>换一组</Button>}
    </div>
  )
}

function SentenceWithBlank({ sentence, blank }: { sentence: ResolvedPracticeEntry; blank: string }) {
  return (
    <span lang="en">
      {sentencePieces(sentence, blank).map((piece, index) => piece.kind === 'blank'
        ? <span key={index} className="textbook-blank">{piece.text}</span>
        : piece.kind === 'note' ? <span key={index} lang="zh" className="textbook-note">{piece.text}</span>
          : <span key={index}>{piece.text}</span>)}
    </span>
  )
}

type Checked = { correct: boolean; answer: string }

/**
 * 作答框：「对答案」只说对不对，错了留着输入让学生再试，不亮答案；答案只在点「看答案」后出现。
 * 判对忽略首尾空格和大小写。
 */
function AnswerField({ label, onCheck }: { label: string; onCheck: (value: string) => Promise<Checked> | Checked }) {
  const [value, setValue] = useState('')
  const [verdict, setVerdict] = useState<boolean | null>(null)
  const [answer, setAnswer] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  async function run(reveal: boolean) {
    if (busy || (!reveal && !value.trim())) return
    setBusy(true)
    setFailed(false)
    try {
      const result = await onCheck(value)
      if (reveal) setAnswer(result.answer)
      else setVerdict(result.correct)
    } catch { setFailed(true) } finally { setBusy(false) }
  }
  return (
    <div className="textbook-answer">
      <form className="textbook-answer-form" onSubmit={event => { event.preventDefault(); void run(false) }}>
        <TextField size="sm" label={label} hideLabel value={value} autoCapitalize="off" autoCorrect="off" spellCheck={false}
          onChange={event => { setValue(event.target.value); setVerdict(null) }} />
        <Button size="sm" type="submit" busy={busy}>对答案</Button>
        {answer === null && <Button size="sm" tone="subtle" onClick={() => void run(true)}>看答案</Button>}
      </form>
      <p className="textbook-answer-result" role="status" data-correct={verdict === null ? undefined : String(verdict)}>
        {failed ? '答案没取到，稍后再试。' : verdict === true ? '对了。' : verdict === false ? '再想想。' : ''}
        {answer !== null && <>{verdict === null ? '' : ' '}答案：<span lang="en">{answer}</span></>}
      </p>
    </div>
  )
}

function DrillCard({ item }: { item: ResolvedPracticeEntry }) {
  return (
    <li className="textbook-drill">
      {item.zh && <p className="textbook-drill-zh">{item.zh}</p>}
      <p className="textbook-drill-stem"><SentenceWithBlank sentence={item} blank={blankText(item)} /></p>
      <p className="textbook-drill-source textbook-muted">{item.sourceTitle}{item.adapted ? ' · 改编' : ''}</p>
      <AnswerField label={`${item.headword} 这题的答案`}
        onCheck={value => ({ correct: matchesAnswer(value, item.answer), answer: item.answer })} />
    </li>
  )
}

/* ── 听力里怎么读 ─────────────────────────────────── */

const LISTEN_PAGE = 30

function ListeningPart({ pack }: { pack: UnitPack }) {
  const items = pack.listening?.items ?? []
  const [shown, setShown] = useState(LISTEN_PAGE)
  const { audioRef, state, toggle } = useSentencePlayer()
  return (
    <div className="textbook-listening">
      <audio ref={audioRef} preload="none" hidden />
      {items.length === 0 && <p className="textbook-muted">真题听力里还没有这个单元的词。</p>}
      {items.length > 0 && (
        <RowList className="textbook-listen-list" board>
          {items.slice(0, shown).map(item => {
            const key = listeningItemKey(item)
            const playing = state.key === key && state.phase === 'playing'
            const loading = state.key === key && state.phase === 'loading'
            const failed = state.key === key && state.phase === 'error'
            return (
              <Row key={key} padding="home" className="textbook-listen-row">
                <Button size="sm" tone="subtle" className="textbook-listen-play" busy={loading}
                  icon={playing ? <Pause size={16} /> : <Play size={16} />} label={playing ? '停' : `从这一句开始放：${item.text}`}
                  onClick={() => void toggle(item)} />
                <span className="textbook-listen-body">
                  <span className="textbook-listen-text" lang="en">{highlight(item.text, item.surface)}</span>
                  {item.zh && <span className="textbook-listen-zh">{item.zh}</span>}
                  <span className="textbook-listen-meta textbook-muted">
                    <span lang="en">{item.headword}</span> · {item.shortTitle ?? ''}{failed ? ' · 这一句暂时放不了' : ''}
                  </span>
                </span>
              </Row>
            )
          })}
        </RowList>
      )}
      {items.length > shown && <Button size="sm" onClick={() => setShown(value => value + LISTEN_PAGE)}>再看 {Math.min(LISTEN_PAGE, items.length - shown)} 句</Button>}
    </div>
  )
}

function highlight(text: string, surface?: string): ReactNode {
  if (!surface) return text
  const at = text.indexOf(surface)
  if (at < 0) return text
  return <>{text.slice(0, at)}<strong>{surface}</strong>{text.slice(at + surface.length)}</>
}

/* ── 本单元语法 ───────────────────────────────────── */

const GRAMMAR_NONE = '本单元语法在高考语法填空里不单独设空。'

function GrammarPart({ pack }: { pack: UnitPack }) {
  const grammar = pack.grammar
  const targets = useMemo(() => grammar?.targets ?? [], [grammar])
  const [items, setItems] = useState<GrammarItem[] | null>(null)
  const [state, setState] = useState<'loading' | 'ok' | 'closed' | 'error'>('loading')
  const [attempt, setAttempt] = useState(0)
  const none = !grammar || grammar.coverage === 'none' || targets.length === 0
  useEffect(() => {
    if (none) return undefined
    const controller = new AbortController()
    fetchUnitGrammarItems(targets, 10, controller.signal).then(result => { setItems(result); setState('ok') })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return
        setState((reason as { status?: number })?.status === 404 ? 'closed' : 'error')
      })
    return () => controller.abort()
  }, [none, targets, attempt])

  if (none) return <p className="textbook-muted">{grammar?.message || GRAMMAR_NONE}</p>
  return (
    <div className="textbook-grammar">
      {grammar?.displayAs && <h2 className="textbook-subhead">{grammar.displayAs}</h2>}
      {grammar?.why && <p className="textbook-muted">{grammar.why}</p>}
      {state === 'loading' && <Skeleton height={160} />}
      {state === 'closed' && <p className="textbook-muted">语法单句题还没开放，开放后这里会列出本单元语法的真题单空题。</p>}
      {state === 'error' && <Notice kind="error" action={{ label: '重试', onClick: () => { setState('loading'); setAttempt(value => value + 1) } }}>语法题没读到</Notice>}
      {state === 'ok' && items?.length === 0 && <p className="textbook-muted">题库里暂时没有对应的单空题。</p>}
      {state === 'ok' && items && items.length > 0 && (
        <ol className="textbook-drill-list">
          {items.map(item => (
            <li key={item.itemId} className="textbook-drill">
              <p className="textbook-drill-stem" lang="en">
                {item.stem.before}<span className="textbook-blank">______</span>{item.stem.hint ? ` (${item.stem.hint})` : ''}{item.stem.after}
              </p>
              <p className="textbook-drill-source textbook-muted">{item.sources[0]?.label ?? ''}{item.multipleAnswers ? ' · 可有多个答案' : ''}</p>
              <AnswerField label="这题的答案" onCheck={async value => {
                const result = await checkGrammarItem(item.itemId, value)
                return { correct: result.correct, answer: result.answers.join(' / ') }
              }} />
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

/* ── 话题配套 ─────────────────────────────────────── */

const TOPIC_KINDS: Array<{ key: string; label: string }> = [
  { key: 'reading', label: '阅读' },
  { key: 'clozeOrSeven', label: '完形或七选五' },
  { key: 'listening', label: '听力' },
]

function TopicsPart({ pack }: { pack: UnitPack }) {
  const topics = pack.topics
  const kinds = TOPIC_KINDS.map(kind => ({ ...kind, pick: topics?.picks?.[kind.key] as PackTopicPick | undefined }))
    .filter(kind => kind.pick?.status === 'ok' && kind.pick.items.length > 0)
  return (
    <div className="textbook-topics">
      {(topics?.labels ?? []).length > 0 && (
        <p className="textbook-topic-labels">
          {topics!.labels!.map(label => <Chip key={label} title={label}>{label.split('-').at(-1)}</Chip>)}
        </p>
      )}
      {topics?.why && <p className="textbook-muted">{topics.why}</p>}
      {kinds.length === 0 && <p className="textbook-muted">还没有配好同话题的真题。</p>}
      {kinds.map(kind => (
        <section key={kind.key} className="textbook-topic-kind" aria-labelledby={`topic-${kind.key}`}>
          <h2 id={`topic-${kind.key}`} className="textbook-subhead">{kind.label}</h2>
          <RowList>
            {kind.pick!.items.map(item => (
              <Row key={`${item.paperId}|${item.groupId}`} padding="home" className="textbook-topic-row"
                action={{ kind: 'link', label: `${item.shortTitle ?? item.paperId} ${groupLabel(item.groupType, item.groupId)}`, href: groupHref(item) }}>
                <span>{item.shortTitle ?? item.paperId} · {groupLabel(item.groupType, item.groupId)}</span>
                <span className="textbook-topic-meta">
                  {typeof item.beyondWords === 'number' && <span className="textbook-muted">超出进度 {item.beyondWords} 词</span>}
                  {item.role === 'main' && <Chip>主推</Chip>}
                </span>
              </Row>
            ))}
          </RowList>
        </section>
      ))}
    </div>
  )
}
