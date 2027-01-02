import { PageName } from '../../components/PageName.tsx'
import { formSenseOf, verbFormOnly, verbSensesFirst } from '../../../../shared/paper-dictionary/formSense.mjs'
import { pronunciationsFor } from '../../../../shared/paper-dictionary/pronunciations.mjs'
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { X } from '../../icons'
import { DisclosureIcon } from '../../icons/MotionIcons'
import { Button, ButtonLink } from '../../shared-ui/Button'
import { Chip } from '../../shared-ui/Chip'
import { Notice } from '../../shared-ui/Notice'
import { PronunciationButton } from '../../shared-ui/PronunciationButton'
import { SenseFigure } from '../../shared-ui/SenseFigure'
import { SkeletonOver } from '../../shared-ui/Skeleton'
import { useDelayedBusy } from '../../shared-ui/useDelayedBusy.ts'
import { fetchOtterEntry, fetchOtterSenseExamples, isEntryId, isExtraEntry, type Accents, type OtterEntry, type OtterEntryLink, type OtterExample, type OtterFrequencyBadge, type OtterNameMark, type OtterSense } from '../../services/paperDictionary'
import { getDictionaryAudioSnapshot, playDictionaryAudio, prepareDictionaryAudio, subscribeDictionaryAudio } from '../paper-browse/selection/dictionaryAudio'
import { SourceLine, SourceLineList } from '../../shared-ui/SourceLine'
import { exampleSourceHref, exampleWordSpan } from './sourceHref'
import { EntryOccurrences } from './EntryOccurrences'
import { isNameOnly, nameSurfaceOf } from './nameCard'
import { showContextSense } from './showContextSense'
import { usualSenseOf } from './usualSense'
import { NAME_KIND_LABELS, WORD_ALONE_LABEL, WORD_HERE_LABEL } from './otterLabels'
import { FrequencyBadge } from '../../shared-ui/FrequencyBadge'
import { EntryHeard, WordPartners } from './WordInsights'
import { BreakdownFormula, WordBreakdown } from './WordBreakdown'
import { EntryBodySkeleton, EntryTitleSkeleton } from './EntrySkeleton'
import { LookupStartContext } from './lookupStart'
import './dictionaryEntry.css'
import { errorText } from '../shared/errorCopy.ts'

const RELATED_PHRASE_LIMIT = 12
/** 一个词条最多替几个没例句的义项去生产词典里补一句（BUB-479）；和 senseExamples.mjs 的 MAX_SENSES 一样。 */
const FILL_SENSE_LIMIT = 16

/** 派生词借词根的图（BUB-545）：「词根 produce + -er」。 */
function borrowedNote({ root, affixes }: { root: string; affixes: string[] }) {
  return `词根 ${root}${affixes.length ? ` + ${affixes.map(affix => `-${affix}`).join(' ')}` : ''}`
}

/** 占着释义位置的那句「打开讲评可看……」：about 写明看的是短语的还是单词的意思。 */
type LeakNote = (about?: string) => ReactNode
export type LeadPhrase = {
  headword: string; glossZh: string; href: string; newTab?: boolean
  leakNote?: LeakNote | null
  /** 单词自己没判过本文义时，按它在短语里的词性挑的义；known 是别的卷上判过的（BUB-765）。 */
  word?: { senseId: string; known: boolean }
}

type EntryProps = {
  senseId?: string | null
  /** 选项里判过的义项（BUB-594）：只排第一，不标「本文」、不滚过去，行数和没判过的一样。 */
  leadSenseId?: string | null
  /** 从卷面点出来的词在词汇报告里的判定（BUB-634）：off 决定这一处出不出「超纲」标签，line 写在释义下面。 */
  verdict?: { line: string | null; off?: true } | null
  /** 这一处是人名、地名、缩写……（按处判好的，BUB-564）：先写明，再列平常的意思。有本文义时不给。 */
  nameMark?: OtterNameMark | null
  /** 点到的词是这条短语的词，短语在这里判过本文义：「本文」给它，单词自己的本文义（senseId）排第二行（BUB-765）。 */
  leadPhrase?: LeadPhrase | null
  /** 从卷面、原文点出来的写法（sprang、enforcing）：只能当动词的变形，动词义项排前面（不隐藏别的）。 */
  surface?: string
  /** 选区前一个词（precedingWordOf）：词形等于 form 义项时按它排形容词义、动词义谁在前。 */
  before?: string
  /** 现在还不能列的义项（会写出旁边那个空的答案）→ 换成写什么：轮到它当小卡主行、短语下面那行时用（BUB-765）。 */
  blankLeaks?: ReadonlyMap<string, LeakNote>
  onClose?: () => void
} & (
  | {
    density: 'quick'
    entry?: OtterEntry | null
    surface: string
    /** 词形也是别的词条的变形（lives：life、live）。 */
    alternatives?: OtterEntryLink[]
    pending: boolean
    /** 这一处两次都没查完：不知道在不在短语里，平常的意思前写「单独用时」（BUB-765）。 */
    placeUnknown?: boolean
    fallback?: ReactNode
    notice?: ReactNode
    phrases?: ReactNode
    menu: ReactNode
    actions: ReactNode
  }
  | { density: 'full'; entry?: OtterEntry; word?: string; returnHref?: string; alternatives?: OtterEntryLink[]
    /** 从查词框过来：那次查词从哪一刻等起（performance.now()），两段等待接成一段，灰块中间不断（BUB-820）。 */
    pendingSince?: number
    /** 手机底部抽屉里：词头、读音已经在收起那一行里了，这里只放下面的内容。 */
    headless?: boolean
    /** 「在卷子里」一节；词条页由 App 给（带题组卡片，能加入草稿卷），不给就出不带加入键的那一版。 */
    occurrences?: (entry: OtterEntry) => ReactNode }
)

export function DictionaryEntry(props: EntryProps) {
  const quick = props.density === 'quick' ? props : null
  const word = props.density === 'full' ? props.word : undefined
  const returnHref = props.density === 'full' ? props.returnHref : undefined
  const [loaded, setLoaded] = useState<OtterEntry | null>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [otherToggled, setOtherOpen] = useState<boolean | null>(null)
  const [openRelatedEntryId, setOpenRelatedEntryId] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [audioError, setAudioError] = useState(false)
  const [filled, setFilled] = useState<{ entryId: string; examples: Record<string, OtterExample> } | null>(null)
  const audio = useSyncExternalStore(subscribeDictionaryAudio, getDictionaryAudioSnapshot)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const contextRef = useRef<HTMLLIElement>(null)
  // 整页自己去取词条时，灰块出了就留满 500ms，真词条到了也先不换上；小卡照旧等完就换（DESIGN.md §5 Waiting）。
  const fetching = Boolean(word && loaded === undefined && !error)
  const pendingSince = props.density === 'full' ? props.pendingSince : undefined
  const phase = useDelayedBusy(quick?.pending ?? fetching, { pendingSince })
  const holding = Boolean(word) && phase === 'waiting'
  const entry = props.entry ?? (holding ? undefined : loaded)
  const isPhrase = entry?.kind === 'phrase'
  const leadPhrase = props.leadPhrase ?? null
  const phraseLeads = leadPhrase !== null
  const context = entry?.senses.find(sense => sense.senseId === props.senseId)
  // 本文义在收起的那一组里时，那一组直接展开，好停在这个义上（BUB-552）。
  const otherOpen = otherToggled ?? Boolean(context?.folded)
  const lead = context ? undefined : entry?.senses.find(sense => sense.senseId === props.leadSenseId)
  const full = props.density === 'full'
  const onLists = Boolean(entry?.lists.some(list => list === '3000' || list === '3100'))
  // 点到的是人名、地名里的词（BUB-564）：小卡是这个名字的卡，词头照卷面写（Rose、Fuller），不挂普通词的考频和标签。
  const nameMark = entry && !context ? props.nameMark ?? null : null
  // 「超纲」：卷里点的词以报告对这一处的判断为先（专名、文中写明意思的不出），别处按服务器给的词的归类。名字不谈超纲，展开的词条里也不标。
  const offSyllabus = nameMark ? false : props.verdict ? Boolean(props.verdict.off) : Boolean(entry?.offSyllabus)
  const listLabel = !entry || isPhrase || entry.properName ? null : offSyllabus ? '超纲' : onLists && !entry.curriculumRoot && !entry.indexTier ? '高考词汇' : null
  const headless = props.density === 'full' && Boolean(props.headless)
  const relatedPhrases = entry?.relatedPhraseLinks ?? []
  const relatedOpen = openRelatedEntryId === entry?.entryId
  const morePhrases = relatedPhrases.length - RELATED_PHRASE_LIMIT
  const pending = quick?.pending ?? (fetching || holding)
  const Title = word ? 'h1' : 'h2'
  const nameWord = nameMark && quick ? nameSurfaceOf(quick.surface) : null
  // 卷面写法不是这个词条的词头（Fuller 查到 full）：音标、释义都不是这个名字的，小卡不列，只留去那个词条的键。
  const nameOnly = nameWord !== null && isNameOnly(nameWord, entry?.headword)
  const nameLine = nameWord && nameMark && <p className="otter-gloss" data-name-mark={nameMark.kind}><Chip>本文</Chip> {NAME_KIND_LABELS[nameMark.kind]}
    {nameMark.text && <>，<span lang="en">{nameMark.text}</span></>}</p>
  const title = nameWord ?? entry?.headword ?? (word && isEntryId(word) ? null : word) ?? quick?.surface
  const returnInHistory = Boolean(returnHref && window.history.state?.otterFromSelection)

  const lookupStart = useRef<number>(undefined)
  const waitingKey = quick ? quick.pending : word
  // 点「重试」是新的一段等待，从那一刻重新数。
  useLayoutEffect(() => {
    if (waitingKey) lookupStart.current = (attempt ? undefined : pendingSince) ?? performance.now()
  }, [waitingKey, pendingSince, attempt])

  useEffect(() => {
    if (!word) return
    const controller = new AbortController()
    fetchOtterEntry(word, controller.signal).then(setLoaded).catch((error: unknown) => {
      if (!controller.signal.aborted) setError(errorText(error, { subject: '这个词条' }))
    })
    return () => controller.abort()
  }, [word, attempt])

  // 旧地址里是被并掉的词条 id（BUB-512）：服务器给的是保留词条，把地址换成它，不留中间页，返回键也不回旧地址。
  const redirectedFrom = full && word && loaded?.redirectedFrom === word ? loaded.entryId : null
  useEffect(() => {
    if (!redirectedFrom) return
    const url = new URL(window.location.href)
    if (url.searchParams.get('w') !== word) return
    url.searchParams.set('w', redirectedFrom)
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
  }, [redirectedFrom, word])

  // 没例句的义项：词条先出来，再去生产词典索引里补一句（失败或没就绪就保持只列义项）。
  const missingSenseIds = full && entry && !isExtraEntry(entry) ? [
    ...entry.senses.filter(s => !s.folded && s.origin !== 'dictionary'),
    ...entry.senses.filter(s => s.folded),
  ].filter(s => !s.examples.length).slice(0, FILL_SENSE_LIMIT).map(s => s.senseId).join(',') : ''
  const entryId = entry?.entryId
  useEffect(() => {
    if (!entryId || !missingSenseIds) return
    const controller = new AbortController()
    fetchOtterSenseExamples(entryId, missingSenseIds.split(','), controller.signal).then(result => {
      if (result && !result.pending) setFilled({ entryId, examples: result.examples })
    }).catch(() => {})
    return () => controller.abort()
  }, [entryId, missingSenseIds])
  const fillFor = (sense: OtterSense) => sense.examples.length || filled?.entryId !== entry?.entryId
    ? sense.examples : filled?.examples[sense.senseId] ? [filled.examples[sense.senseId]] : []

  useLayoutEffect(() => {
    if (!full) return
    titleRef.current?.focus({ preventScroll: true })
    // 短语领头时，短语和这个词的义都在最上面，不往下滚。
    return contextRef.current && !phraseLeads ? showContextSense(contextRef.current, Boolean(word)) : undefined
  }, [full, word, entry, context, phraseLeads])

  const accentButtons = (urls: Accents | null | undefined, ipas?: Accents) => (['uk', 'us'] as const).map(accent => {
    const url = urls?.[accent]
    const ipa = ipas?.[accent] ?? null
    const label = accent === 'uk' ? '英' : '美'
    return <PronunciationButton key={accent} label={label} ipa={ipa} playback={url ? {
      label: `播放${label}式读音${ipa ? ` ${ipa}` : ''}`,
      state: audio.key === url ? audio.state : 'idle',
      prepare: () => prepareDictionaryAudio(url),
      play: () => {
        setAudioError(false)
        void playDictionaryAudio(url).catch(() => setAudioError(true))
      },
    } : undefined} />
  })
  function pronunciations(items: OtterEntry['pronunciations'], showLabels: boolean) {
    // 短语多半没有音标，只有整条录音（BUB-785）。
    if (!items.length && (entry?.audio?.uk || entry?.audio?.us)) return <div className="otter-pronunciations">{accentButtons(entry.audio)}</div>
    return items.map(item => (
      <div key={item.pronunciationId} className="otter-pronunciations">
        {showLabels && item.label && <span>{item.label}</span>}
        {accentButtons(item.audio, item.ipa)}
      </div>
    ))
  }

  const frequency = entry?.frequency
  const frequencyBadge = ({ counts, realPapers, years }: OtterFrequencyBadge) =>
    <FrequencyBadge gaokao={counts.real} mock={counts.mock} mockGroups={counts.mockGroups} papers={counts.papers} realPapers={realPapers} byYear={counts.byYear} years={years} />
  const badge = entry && !isPhrase ? (frequency
    ? frequencyBadge(frequency)
    // 没走底座时读词条自带计数；全 0（新升的派生词条要等判义才有数）整行不显示（规划线程 12-18）。
    : entry.counts && entry.frequencySource !== 'index' && entry.counts.gaokao + entry.counts.mock > 0 ? <FrequencyBadge gaokao={entry.counts.gaokao} mock={entry.counts.mock} /> : null) : null
  // 选中的词形正好是某个义项的 form（experienced →「有经验的」）：先给它，再给第一个动词或名词义（多数分词是动词用法）。
  const formPick = !context && entry && props.surface ? formSenseOf(entry, props.surface, props.before) : null
  const usual = usualSenseOf(entry, { senseId: props.senseId, leadSenseId: props.leadSenseId, surface: props.surface, before: props.before, word: leadPhrase?.word })
  // 会把旁边空的答案写出来的义不列，也不换成排后面的（那多半是错的意思），只写一句说明（BUB-765）。
  const leakNoteOf = (sense: OtterSense | null | undefined) => (sense && (!context || leadPhrase) && props.blankLeaks?.get(sense.senseId)) || null
  const leaks = (sense: OtterSense | null | undefined) => leakNoteOf(sense) !== null
  const quickSense = leaks(usual) ? undefined : usual
  // 选项判过的义项排第一时，行数仍和没判过的一样：本来只有一行的（educated）不补第二行。
  const second = lead && formPick?.second ? [formPick.first, formPick.second].find(sense => sense !== lead) : formPick?.second
  const formSecond = leaks(second) ? undefined : second
  // found 又是 find 的过去式：原形的几个常用义单列一节，卷子里判给原形的更多就排在本词条的义项前面（BUB-561）。
  const formBase = entry?.formBase
  const baseTitle = formBase ? <><span lang="en">{formBase.headword}</span> 的{/^[a-z-]/iu.test(formBase.label) ? ' ' : ''}{formBase.label}</> : null
  // 没判出本文义、卷子里这个词形多半是原形的变形（found）：先给原形的义项，再给本词条的「创立」。人名 Rose 不是 rise 的过去式，不给。
  const baseSense = quick && !context && !nameMark && !formPick && !leadPhrase && formBase?.first ? formBase.senses[0] : null
  const baseFirst = leaks(baseSense) ? null : baseSense
  const leakNote = nameOnly || leadPhrase ? null : leakNoteOf(usual) ?? leakNoteOf(baseSense)
  // 短语领头：两行左右对齐、一样醒目，单词那行永远在（Owner 12-29）。判过的写「这个词在这里」，没判过的写「单独用时」，不冒充本文义。
  // 会露答案的只留名字，说明写清看的是谁的意思；两行都露时合写一句，不出两个一样的键。
  const wordLeak = leakNoteOf(usual)
  const phraseLeak = leadPhrase?.leakNote ?? null
  const leadLines = leadPhrase && <div className="otter-lead-lines">
    <p className="otter-gloss" data-lead-phrase=""><Chip>本文</Chip><span>
      <ButtonLink size="sm" tone="strong" lang="en" href={leadPhrase.href} {...(leadPhrase.newTab ? { target: '_blank', rel: 'noopener' } : {})}>{leadPhrase.headword}</ButtonLink> {phraseLeak ? !wordLeak && phraseLeak('短语的意思') : leadPhrase.glossZh}</span></p>
    {entry && usual && <p className="otter-gloss" data-word-here={context ? 'here' : 'usual'}><Chip>{context ? WORD_HERE_LABEL : WORD_ALONE_LABEL}</Chip><span>
      <b lang="en">{entry.headword}</b> {wordLeak ? !phraseLeak && wordLeak('单词的意思') : <><i lang="en">{usual.pos}</i> {usual.glossZh}</>}</span></p>}
    {phraseLeak && wordLeak && <p className="otter-gloss" data-leak-note=""><span>{phraseLeak('短语和单词的意思')}</span></p>}
  </div>
  const baseLine = baseFirst && <p className="otter-gloss" data-form-base="">{baseTitle}：<i lang="en">{baseFirst.pos}</i> {baseFirst.glossZh}</p>
  // 音标跟着小卡给的那个意思走；read 分不出是不是过去式，两个读音都给，写明是哪个（BUB-781）。
  const quickPronunciations = entry ? pronunciationsFor(entry, quickSense ? [quickSense.senseId] : [entry.senses[0]?.senseId ?? ''], quick?.surface ? [quick.surface] : []) : []
  const formsOf = (item: Pick<OtterEntry, 'headword' | 'variants' | 'forms'>) => [item.headword, ...item.variants, ...item.forms.map(form => form.form)]
  const forms = entry ? formsOf(entry) : []
  const alternatives = headless ? [] : props.alternatives?.filter(item => item.entryId !== formBase?.entryId) ?? []
  const verbFirst = props.density === 'full' && !context && verbFormOnly(entry, props.surface)
  const order = (senses: OtterSense[]) => {
    const sorted = verbFirst ? verbSensesFirst(senses) : senses
    return lead && sorted.includes(lead) ? [lead, ...sorted.filter(sense => sense !== lead)] : sorted
  }
  const byCount = (senses: OtterSense[], tier: 'gaokao' | 'mock') => entry?.sensesByUse ? senses
    : senses.sort((a, b) => b.counts[tier] - a.counts[tier])
  const sections: { title: string; senses: OtterSense[]; folded?: boolean }[] = entry && full ? [
    { title: '真题里的意思', senses: order(byCount(entry.senses.filter(s => s.origin === 'gaokao'), 'gaokao')) },
    { title: '模拟题里还出现', senses: order(byCount(entry.senses.filter(s => s.origin === 'mock'), 'mock')) },
    { title: '其他意思', senses: order(entry.senses.filter(s => s.folded)), folded: true },
  ] : []
  // 刚升的词条（BUB-518 的派生词、合成词、课标词根）还没判义，义项全在「其他意思」：不折叠，标题叫「意思」，
  // 免得词条页只剩一个折叠按钮（拆词卡原来直接列释义）。
  if (sections.length && sections.every(section => section.folded || !section.senses.length)) {
    sections[2] = { title: '意思', senses: sections[2].senses }
  }

  /** 一条义项：词性、释义、例句、配图。 */
  function renderSense(sense: OtterSense, examples: OtterExample[], forms: string[]) {
    const body = <>
      <p className="otter-gloss"><i lang={isPhrase ? undefined : 'en'}>{sense.pos}</i> {sense.glossZh} {sense === context && <Chip>{leadPhrase ? WORD_HERE_LABEL : '本文'}</Chip>}</p>
      {examples.length > 0 && <SourceLineList label="例句">
        {examples.slice(0, expanded[sense.senseId] ? undefined : 1).map(example =>
          <SourceLine key={example.exampleId} text={example.text} span={exampleWordSpan(example, forms)}
            ranges={example.highlightRanges} layout="sentence" label={example.source.label}
            href={example.source.linkable === false ? null : exampleSourceHref(example, forms)} />)}
      </SourceLineList>}
      {examples.length > 1 && <Button size="sm" aria-expanded={Boolean(expanded[sense.senseId])}
        icon={<DisclosureIcon size={12} expanded={Boolean(expanded[sense.senseId])} />}
        onClick={() => setExpanded({ ...expanded, [sense.senseId]: !expanded[sense.senseId] })}>
        {expanded[sense.senseId] ? '收起例句' : `更多例句 ${examples.length - 1}`}
      </Button>}
    </>
    return <li key={sense.senseId} ref={sense === context ? contextRef : undefined}>
      {sense.asset ? <div className="otter-sense--figure">
        <div className="otter-sense-text">{body}</div>
        <SenseFigure className="otter-sense-figure" src={sense.asset.image.src} alt={sense.asset.image.alt}
          width={sense.asset.image.width} height={sense.asset.image.height} caption={sense.asset.caption}
          sourceNote={sense.asset.borrowed ? borrowedNote(sense.asset.borrowed) : null} />
      </div> : body}
    </li>
  }

  // 原形在前时，词头下不写本词条的卷数（found「创立」几次会被读成 found 一共几次）：各自的卷数跟着各自的义项。
  const baseLeads = Boolean(formBase?.first) && !nameMark
  const ownBadgeInBody = full && baseLeads

  const baseLink = formBase && <div className="otter-actions"><ButtonLink size="sm" href={`?${new URLSearchParams({ view: 'word', w: formBase.entryId })}`}>
    看 <span lang="en">{formBase.headword}</span> 的全部意思</ButtonLink></div>
  // 这个词形一次没判给原形（amazed）：没有义项可列，只留一行去原形的链接。
  const baseSection = full && formBase ? formBase.senses.length === 0 ? baseLink : (
    <section key="form-base" aria-label={`${formBase.headword} 的${formBase.label}`} className="otter-senses">
      <h3>{baseTitle}</h3>
      {formBase.frequency && frequencyBadge(formBase.frequency)}
      <ol>{formBase.senses.map(sense => renderSense(sense, sense.examples, formsOf(formBase)))}</ol>
      {baseLink}
    </section>
  ) : null

  return (
    <div className={`otter-entry otter-entry--${props.density}${full ? '' : ' paper-selection-card paper-dictionary-card'}`}
      data-loading={quick && pending ? '' : undefined} data-reserved={pending && phase !== 'waiting' ? '' : undefined} onKeyDown={returnHref ? event => {
      if (event.key === 'Escape') {
        if (returnInHistory) window.history.back()
        else window.location.replace(returnHref)
      }
    } : undefined}>
      {word && <PageName name={title} />}
      {returnHref && <ButtonLink size="sm" href={returnHref} onClick={event => {
        if (!returnInHistory || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        window.history.back()
      }}>回到原句</ButtonLink>}
      {!headless && <header className="otter-entry-heading">
        {title && <Title ref={titleRef} tabIndex={full ? -1 : undefined} lang="en">{title}</Title>}
        {!title && pending && <EntryTitleSkeleton />}
        {entry && listLabel && !nameWord && <Chip>{listLabel}</Chip>}
        {quick?.fallback && <Chip>通用词典</Chip>}
        {quick?.menu}
        {props.onClose && <Button size="sm" className="otter-close" label={full ? '关闭完整词条' : '关闭'} icon={<X size={16} />} onClick={props.onClose} />}
      </header>}
      {/* 升了词条的派生词、合成词（BUB-518）：标题下留构词行；拆了看不出意思的（opaque）没有。 */}
      {full && entry?.morphology && <div className="otter-breakdown otter-breakdown--full">
        <BreakdownFormula parts={entry.morphology.parts} compound={entry.morphology.kind === 'compound'} related={entry.morphology.related} />
        {entry.morphology.phrase && <p className="otter-breakdown-phrase">
          短语 <a lang="en" href={`?${new URLSearchParams({ view: 'word', w: entry.morphology.phrase.entryId })}`}>{entry.morphology.phrase.headword}</a>
        </p>}
      </div>}
      {full && Boolean(entry?.mergedHeadwords?.length) && (
        <p className="otter-alternatives">也写作：<span lang="en">{entry?.mergedHeadwords?.join('、')}</span></p>
      )}
      {alternatives.length > 0 && (
        <p className="otter-alternatives">也可能是：{alternatives.map(({ entryId, headword }, index) => (
          <span key={entryId}>{index > 0 && '、'}<a lang="en"
            {...(quick ? { target: '_blank', rel: 'noopener' } : {})} href={`?${new URLSearchParams({ view: 'word', w: entryId })}`}>{headword}</a></span>
        ))}</p>
      )}
      {pending && <EntryBodySkeleton density={props.density} reserved={phase !== 'waiting'} />}
      {error && !holding && <Notice kind="error" action={{ label: '重试', onClick: () => { setError(''); setAttempt(n => n + 1) } }}>{error}</Notice>}
      {/* 没有词条的派生词出拆词卡（BUB-518），拆词表里也没有才说「暂未加入」。 */}
      {!quick && entry === null && (word && !isEntryId(word)
        ? <LookupStartContext value={lookupStart}><WordBreakdown word={word} density="full" notFound={<Notice kind="info">该词暂未加入</Notice>} /></LookupStartContext>
        : <Notice kind="info">该词暂未加入</Notice>)}
      {quick && <LookupStartContext value={lookupStart}>{quick.notice}</LookupStartContext>}
      {entry && !headless && !nameOnly && !(nameWord && nameMark?.kind === 'abbr') && pronunciations(full ? entry.pronunciations : quickPronunciations, full || quickPronunciations.length > 1)}
      {!headless && !ownBadgeInBody && !baseFirst && !nameWord && badge}
      {audioError && <Notice kind="error">读音播放失败，请重试</Notice>}
      {nameLine}
      {!headless && leadLines}
      {quick && <>
        {!lead && baseLine}
        {quickSense && !nameOnly && !leadPhrase && <p className="otter-gloss">{context ? <Chip>本文</Chip> : quick.placeUnknown && !isPhrase && <Chip>{WORD_ALONE_LABEL}</Chip>}{nameMark && <span className="otter-usual">平常的意思</span>} <i lang={isPhrase ? undefined : 'en'}>{quickSense.pos}</i> {quickSense.glossZh}</p>}
        {leakNote && <p className="otter-gloss" data-leak-note="">{leakNote()}</p>}
        {formSecond && !nameOnly && !leadPhrase && <p className="otter-gloss" data-form-second=""><i lang="en">{formSecond.pos}</i> {formSecond.glossZh}</p>}
        {lead && baseLine}
        {!nameMark && props.verdict?.line && <p className="otter-verdict">{props.verdict.line}</p>}
        {quick.fallback}
        {quick.phrases}
        {/* 「加入生词本」等的时候就能点；「完整词条」的位置先占着，词条来了它不挪。 */}
        {(pending || quick.actions) && <div className="otter-actions">
          {pending && <SkeletonOver className="otter-skeleton-fit"><Button size="sm" tone="strong">完整词条</Button></SkeletonOver>}
          {quick.actions}
        </div>}
      </>}
      {full && <div className="otter-entry-body"><div className="otter-entry-main">
      {baseLeads && baseSection}
      {sections.filter(section => section.senses.length).map(({ title, senses, folded }, index) => (
        <section key={title} aria-label={title} className="otter-senses">
          {folded ? <Button size="sm" aria-expanded={otherOpen} onClick={() => setOtherOpen(!otherOpen)}
            icon={<DisclosureIcon size={12} expanded={otherOpen} />}>{title}</Button> : <h3>{title}</h3>}
          {index === 0 && ownBadgeInBody && badge}
          {(!folded || otherOpen) && <ol>
            {senses.map(sense => renderSense(sense, fillFor(sense), forms))}
          </ol>}
        </section>
      ))}
      {!baseLeads && baseSection}
      </div><div className="otter-entry-rail">
      {full && relatedPhrases.length > 0 && (
        <section aria-label={isPhrase ? '相关词条' : '相关短语'} className="otter-senses">
          <h3>{isPhrase ? '相关词条' : '相关短语'}</h3>
          <div className="otter-actions">
            {relatedPhrases.slice(0, relatedOpen ? undefined : RELATED_PHRASE_LIMIT).map(({ entryId, headword }) => (
              <ButtonLink key={entryId} size="sm" lang="en"
                href={`?${new URLSearchParams({ view: 'word', w: entryId })}`}>{headword}</ButtonLink>
            ))}
          </div>
          {morePhrases > 0 && <Button size="sm" aria-expanded={relatedOpen}
            icon={<DisclosureIcon size={12} expanded={relatedOpen} />}
            onClick={() => setOpenRelatedEntryId(relatedOpen ? null : entry?.entryId ?? null)}>
            {relatedOpen ? '收起短语' : `更多短语 ${morePhrases}`}
          </Button>}
        </section>
      )}
      {entry && !isPhrase && !isExtraEntry(entry) && <WordPartners entryId={entry.entryId} />}
      </div><div className="otter-entry-corpus">
      {entry && !isExtraEntry(entry) && (props.density === 'full' && props.occurrences ? props.occurrences(entry) : <EntryOccurrences entry={entry} />)}
      {entry && !isPhrase && !isExtraEntry(entry) && <EntryHeard entryId={entry.entryId} />}
      </div></div>}
    </div>
  )
}
