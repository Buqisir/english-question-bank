import { useEffect, useMemo, useState } from 'react'
import { AppTopbar, type AppTopbarNav } from '../../components/AppTopbar'
import { readBackOrigin } from '../../components/backOrigin'
import { Button } from '../../shared-ui/Button'
import { Checkbox } from '../../shared-ui/Checkbox'
import { Chip, ChipToggle } from '../../shared-ui/Chip'
import { EmptyState } from '../../shared-ui/EmptyState'
import { InfoButton } from '../../shared-ui/InfoButton'
import { Menu } from '../../shared-ui/Menu'
import { Notice } from '../../shared-ui/Notice'
import { SegmentedField } from '../../shared-ui/OptionField'
import { pageColumnProps } from '../../shared-ui/pageColumnProps'
import { PronunciationButton } from '../../shared-ui/PronunciationButton'
import { Row, RowList } from '../../shared-ui/Row'
import { Skeleton, SkeletonGate } from '../../shared-ui/Skeleton'
import { StickyActionBar } from '../../shared-ui/StickyActionBar'
import { useClipboardCopy } from '../../hooks/useClipboardCopy'
import { useWordPlayback } from '../paper-browse/selection/useWordPlayback'
import { ExampleSentence } from '../dictionary/ExampleSentence'
import {
  fetchPaperVocabulary,
  type PaperVocabulary,
  type PaperVocabularyCategory,
  type PaperVocabularyItem,
} from '../../services/paperDictionary'
import {
  DICTATION_WORD_LIMIT,
  PAPER_VOCABULARY_CATEGORY_LABELS,
  PAPER_VOCABULARY_CATEGORY_ORDER,
  codePointRanges,
  inAppBrowser,
  keywordText,
  otherReadingGlosses,
  primaryCategory,
  shownReadings,
  sortVocabulary,
  vocabularyListText,
  type PrintMode,
  recallItems,
  type SortMode,
} from './paperVocabularyModel'
import { errorText } from '../shared/errorCopy.ts'
import { ScrollRow } from '../../shared-ui/ScrollRow.tsx'
import { PaperVocabReportView } from './PaperVocabReportView'
import './paperVocabulary.css'

/**
 * 本卷词汇（獭獭第五期第一档，2026-12-10）。
 * 一份卷里值得教的词：熟词生义、完形考点、低频课标词、短语、超纲词、语法填空考点。
 * 勾选后生成听写单（过生词「直接生成词表」）或打印 / 存为 PDF（浏览器打印）。
 * 调研见方案文档 https://claude.ai/artifact/TvFuuk9coXXsHdFKJ1tyT8（VocabProfile、AntWordProfiler、NGSL Profiler 等）。
 * 只用共享组件（Row、ChipToggle、Chip、Button、Menu、SegmentedField、InfoButton、Notice、EmptyState、ExampleSentence），
 * 不新建共享组件；页面自己只排版。
 */

function VocabularyRow({ item, paperId, checked, onToggle, shownCategory }: {
  item: PaperVocabularyItem
  paperId: string
  checked: boolean
  onToggle: () => void
  /** 这一节（或这个筛选）已经说了的类，小签里不再重复。 */
  shownCategory: PaperVocabularyCategory
}) {
  const readings = shownReadings(item)
  const playbackOf = useWordPlayback()
  const gloss = item.gloss
  const marks = item.categories.filter((category) => category !== shownCategory)
  // 语法填空考点考的是词形变化：标题写「提示词 → 答案形」。
  const formChange = primaryCategory(item) === 'grammar'
    ? item.keywords.find((keyword) => keyword.kind === 'grammarFill' && keyword.prompt && keyword.prompt !== keyword.surface) : null
  const headword = formChange ? `${formChange.prompt} → ${formChange.surface}` : item.headword
  return (
    <Row className="paper-vocabulary-row" padding="none" data-selected={checked ? '' : undefined}>
      <Checkbox className="paper-vocabulary-check" checked={checked} onChange={onToggle}
        aria-label={`选中 ${item.headword}`} />
      <div className="paper-vocabulary-body">
        <div className="paper-vocabulary-head">
          {item.stray
            ? <span className="paper-vocabulary-headword" lang="en">{headword}</span>
            : <a className="paper-vocabulary-headword" lang="en" href={`?${new URLSearchParams({ view: 'word', w: item.entryId })}`}>{headword}</a>}
          {!formChange && readings.map(({ text, label, audio: url }) => <span key={text} className="paper-vocabulary-reading">
            {label && <span className="paper-vocabulary-label">{label}</span>}
            {url ? <PronunciationButton label="" ipa={text} playback={playbackOf(url, `播放 ${item.headword} 的读音 ${text}`)} />
              : <span className="paper-vocabulary-ipa" lang="en-fonipa">{text}</span>}
          </span>)}
          {!formChange && !readings.length && item.audio && <span className="paper-vocabulary-listen">
            <PronunciationButton label="听" ipa={null} playback={playbackOf(item.audio, `播放 ${item.headword} 的读音`)} />
          </span>}
          {marks.length > 0 && <span className="paper-vocabulary-marks">
            {marks.map((category) => <Chip key={category}>{PAPER_VOCABULARY_CATEGORY_LABELS[category]}</Chip>)}
          </span>}
        </div>
        {item.newSense ? (
          <p className="paper-vocabulary-gloss">
            <span className="paper-vocabulary-label">本卷</span>
            {item.newSense.pos && <i lang="en">{item.newSense.pos}</i>} {item.newSense.glossZh}
            {item.curriculumMeanings.length > 0 && <span className="paper-vocabulary-textbook">（课本义：{item.curriculumMeanings.join('；')}）</span>}
          </p>
        ) : gloss && (
          <p className="paper-vocabulary-gloss">
            {gloss.source === 'paper' && <span className="paper-vocabulary-label">卷面注</span>}
            {gloss.pos && <i lang="en">{gloss.pos}</i>} {gloss.glossZh}
          </p>
        )}
        {!formChange && otherReadingGlosses(item).map(({ senseId, pos, glossZh }) => (
          <p key={senseId} className="paper-vocabulary-gloss">{pos && <i lang="en">{pos}</i>} {glossZh}</p>
        ))}
        {/* 完形、语法填空考点的例句就是那道题（答案已填回），考点行只在别的类里出。 */}
        {item.keywords.length > 0 && !(item.example?.text && ['cloze', 'grammar'].includes(primaryCategory(item))) && (
          <p className="paper-vocabulary-keywords">
            <span className="paper-vocabulary-label">考点</span>
            {item.keywords.map(keywordText).join('；')}
          </p>
        )}
        {item.example && (
          <div className="paper-vocabulary-example">
            <ExampleSentence forms={[item.headword]} example={{
              exampleId: `${item.entryId}:${item.example.groupId}`,
              text: item.example.text,
              highlightRanges: codePointRanges(item.example.text, item.example.ranges ?? []),
              source: {
                paperId,
                label: item.example.label,
                groupId: item.example.groupId,
                locator: {
                  ...(item.example.paragraphId && { paragraphId: item.example.paragraphId }),
                  ...(item.example.questionId && { questionId: item.example.questionId }),
                },
              },
            }} />
          </div>
        )}
      </div>
    </Row>
  )
}

export function PaperVocabularyPage({ paperId, version, shellNav, onBack, onOpenDictation }: {
  paperId: string
  version: string | null
  shellNav: AppTopbarNav
  onBack: () => void
  onOpenDictation: (words: string[]) => void
}) {
  const [attempt, setAttempt] = useState(0)
  // 结果带上是哪一次请求的：换卷、重试时旧结果自动作废，不在 effect 里先清空。
  const requestKey = `${paperId}|${version ?? ''}|${attempt}`
  const [result, setResult] = useState<{ key: string; data?: PaperVocabulary | 'out-of-scope' | null; error?: string }>({ key: '' })
  const [filter, setFilter] = useState<PaperVocabularyCategory | 'all'>('all')
  const [sortMode, setSortMode] = useState<SortMode>('paper')
  const [printMode, setPrintMode] = useState<PrintMode>('full')
  // 只记老师改过的勾，其余照服务器给的默认（虚词、初中词默认不勾）。
  const [picked, setPicked] = useState<ReadonlyMap<string, boolean>>(new Map())
  // 词表 / 词汇报告（BUB-634）：写进地址，从卷面菜单能直接打开报告，刷新也还在。
  const [tab, setTab] = useState<'words' | 'report'>(() => new URLSearchParams(window.location.search).get('tab') === 'report' ? 'report' : 'words')
  const [reportReady, setReportReady] = useState(false)
  const [reportTitle, setReportTitle] = useState<{ paperId: string; title: string } | null>(null)
  const clipboard = useClipboardCopy()
  const printBlocked = useMemo(() => inAppBrowser(), [])

  useEffect(() => {
    const controller = new AbortController()
    fetchPaperVocabulary(paperId, version, controller.signal)
      .then((data) => setResult({ key: requestKey, data }))
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) setResult({ key: requestKey, error: errorText(reason, { subject: '本卷词汇' }) })
      })
    return () => controller.abort()
  }, [paperId, version, requestKey])
  const current = result.key === requestKey ? result : null
  const outOfScope = current?.data === 'out-of-scope'
  const data = current?.data === 'out-of-scope' ? undefined : current?.data
  const error = current?.error ?? ''
  const settled = current?.data !== undefined || Boolean(error)

  useEffect(() => {
    // 打印完回到完整版，免得下次在屏幕上看到的还是紧凑版的样子。
    const reset = () => setPrintMode('full')
    window.addEventListener('afterprint', reset)
    return () => window.removeEventListener('afterprint', reset)
  }, [])

  const items = useMemo(() => data?.items ?? [], [data])
  const checkedOf = (item: PaperVocabularyItem) => picked.get(item.entryId) ?? item.defaultSelected
  const visible = filter === 'all' ? items : items.filter((item) => item.categories.includes(filter))
  const selected = visible.filter(checkedOf)
  const dictationWords = selected.filter((item) => item.dictation)
  const recall = recallItems(selected)
  // 卷名没到之前标题留骨架，不先写「本卷」再换。
  const title = data?.paper.shortTitle ?? data?.paper.title ?? (reportTitle?.paperId === paperId ? reportTitle.title : null)
  const allVisibleChecked = visible.length > 0 && selected.length === visible.length
  const sections = filter === 'all'
    ? PAPER_VOCABULARY_CATEGORY_ORDER.map((category) => ({
      category,
      items: sortVocabulary(visible.filter((item) => primaryCategory(item) === category), sortMode),
    })).filter((section) => section.items.length > 0)
    : [{ category: filter, items: sortVocabulary(visible, sortMode) }]

  useEffect(() => {
    if (title) document.title = `${title} · 本卷词汇`
    else if (settled) document.title = '本卷词汇'
  }, [title, settled])

  function toggle(item: PaperVocabularyItem) {
    setPicked((current) => new Map(current).set(item.entryId, !(current.get(item.entryId) ?? item.defaultSelected)))
  }

  function openTab(next: 'words' | 'report') {
    const url = new URL(window.location.href)
    if (next === 'report') url.searchParams.set('tab', next)
    else { url.searchParams.delete('tab'); url.searchParams.delete('passage') }
    window.history.replaceState(window.history.state, '', url)
    setTab(next)
  }

  function toggleAll() {
    setPicked((current) => {
      const next = new Map(current)
      for (const item of visible) next.set(item.entryId, !allVisibleChecked)
      return next
    })
  }

  function print(mode: PrintMode) {
    setPrintMode(mode)
    // 等这一帧把紧凑版的样子画上再叫打印。
    requestAnimationFrame(() => requestAnimationFrame(() => window.print()))
  }

  const tooMany = dictationWords.length > DICTATION_WORD_LIMIT

  return (
    <div className="app-shell paper-vocabulary-shell">
      <AppTopbar {...shellNav} variant="sub" pageTitle="本卷词汇" onBack={onBack} backLabel={readBackOrigin() ? undefined : '返回整卷'} pageWidth="standard" />
      <main {...pageColumnProps('standard', 'paper-vocabulary-page')} data-print-mode={tab === 'report' ? 'report' : printMode}>
        <header className="paper-vocabulary-title">
          <h1>{title ?? (!settled && <Skeleton inline width={160} height={20} />)}<span>本卷词汇{data && tab === 'words' ? ` ${items.length} 词` : ''}</span></h1>
          <SegmentedField className="paper-vocabulary-tab" label="看什么" hideLabel size="sm" value={tab}
            options={[{ value: 'words', label: '词表' }, { value: 'report', label: '词汇报告' }]} onChange={openTab} />
          {tab === 'report' && reportReady && !printBlocked && <Button tone="strong" className="paper-vocabulary-print" onClick={() => window.print()}>打印 A4</Button>}
        </header>
        {outOfScope && <EmptyState>这份卷不在词汇整理范围</EmptyState>}
        {tab === 'report' && !outOfScope && <PaperVocabReportView paperId={paperId} version={version} title={title ?? '本卷'} scopeKnown={settled} onReady={setReportReady} onTitle={setReportTitle} />}
        {tab === 'report' && reportReady && printBlocked && <Notice kind="info">这个应用里不能打印，用系统浏览器打开再打印</Notice>}
        {tab === 'words' && <>
        {!settled && <SkeletonGate pending label="正在整理本卷词汇" skeleton={<>
          <Skeleton height={28} width="60%" /><Skeleton height={64} /><Skeleton height={64} /><Skeleton height={64} />
        </>} />}
        {error && <EmptyState scene="offline" role="alert" action={{ label: '重试', onClick: () => setAttempt((n) => n + 1) }}>{`${error}。`}</EmptyState>}
        {data === null && <EmptyState>这份卷还没整理词汇，稍后再来看</EmptyState>}
        {data && <>
          <div className="paper-vocabulary-tools">
            <ScrollRow className="paper-vocabulary-filters" role="group" aria-label="按类别看">
              <ChipToggle pressed={filter === 'all'} onClick={() => setFilter('all')}>全部 {items.length}</ChipToggle>
              {PAPER_VOCABULARY_CATEGORY_ORDER.filter((category) => data.counts[category] > 0).map((category) => (
                <ChipToggle key={category} pressed={filter === category} onClick={() => setFilter(category)}>
                  {PAPER_VOCABULARY_CATEGORY_LABELS[category]} {data.counts[category]}
                </ChipToggle>
              ))}
            </ScrollRow>
            <SegmentedField className="paper-vocabulary-sort" label="排序" hideLabel size="sm" value={sortMode}
              options={[{ value: 'paper', label: '卷面顺序' }, { value: 'frequency', label: '真题频次' }]}
              onChange={setSortMode} />
          </div>
          {!data.answersIncluded && <Notice kind="info">登录后才列出考点（来自答案）</Notice>}
          <StickyActionBar stick="narrow" surface="paper" className="paper-vocabulary-actions" role="toolbar" aria-label="词表操作">
            <Checkbox className="paper-vocabulary-all" checked={allVisibleChecked} onChange={toggleAll}
              indeterminate={selected.length > 0 && !allVisibleChecked}>
              <span className="paper-vocabulary-wide">已选 </span>{selected.length} / {visible.length}
            </Checkbox>
            <span className="paper-vocabulary-action-buttons">
              <span className="paper-vocabulary-dictation">
                <Button tone="primary" disabled={!dictationWords.length || tooMany}
                  onClick={() => onOpenDictation(dictationWords.map((item) => item.headword))}>
                  {tooMany ? `听写最多 ${DICTATION_WORD_LIMIT} 词` : `生成听写单（${dictationWords.length} 词）`}
                </Button>
                <InfoButton question="哪些词进听写？" topic="听写选词" placement="top-end">
                  只收课标 3000 内的单词，不收虚词和初中词；短语和超纲词暂不进听写。
                </InfoButton>
              </span>
              {printBlocked
                ? <Button tone="strong" busy={clipboard.state === 'pending'} disabled={!selected.length}
                    onClick={() => void clipboard.copy(vocabularyListText(selected))}>
                    {clipboard.state === 'done' ? '已复制' : '复制词表'}
                  </Button>
                : <Menu label="打印 / 存为 PDF" triggerText={<>打印<span className="paper-vocabulary-wide"> / 存为 PDF</span></>} triggerTone="strong" align="end"
                    triggerDisabled={!selected.length} items={[
                      { key: 'full', label: '完整版', description: '带原句和出处', onSelect: () => print('full') },
                      { key: 'compact', label: '紧凑版', description: '只有词、音标和释义', onSelect: () => print('compact') },
                      { key: 'recall', label: '短语与超纲词默写', description: `看中文写英文，${recall.length} 条`,
                        disabled: !recall.length, onSelect: () => print('recall') },
                    ]} />}
            </span>
          </StickyActionBar>
          {printBlocked && <Notice kind="info">这个应用里不能打印，可以复制词表，或用系统浏览器打开再打印</Notice>}
          {clipboard.error && <Notice kind="error">{clipboard.error}</Notice>}
          <div className="paper-vocabulary-print-head" aria-hidden="true">
            <strong>{title ? `${title} · ` : ''}{printMode === 'recall' ? '短语与超纲词默写' : '本卷词汇'}</strong>
            <span>{printMode === 'recall' ? `${recall.length} 条` : `${selected.length} 词`}</span>
          </div>
          {recall.length > 0 && <div className="paper-vocabulary-recall" aria-hidden="true">
            {(['phrase', 'outOfSyllabus'] as const).map((category) => {
              const group = recall.filter((item) => item.categories.includes('phrase') === (category === 'phrase'))
              return group.length > 0 && <section key={category}>
                <h2>{PAPER_VOCABULARY_CATEGORY_LABELS[category]}<span>{group.length}</span></h2>
                <ol>{group.map((item) => <li key={item.entryId}>
                  <span>{category === 'phrase' ? '' : `${item.gloss?.pos ?? ''} `}{item.gloss?.glossZh}</span>
                  <span className="paper-vocabulary-recall-blank" />
                </li>)}</ol>
              </section>
            })}
          </div>}
          {visible.length === 0 && <EmptyState>这一类没有词</EmptyState>}
          {sections.map((section) => (
            <section key={section.category} className="paper-vocabulary-section"
              data-empty-print={section.items.some(checkedOf) ? undefined : ''}>
              {filter === 'all' && <h2>
                {PAPER_VOCABULARY_CATEGORY_LABELS[section.category]}
                {/* 屏幕上是这一节共几个，打印出来是这一节印了几个（只印勾选的）。 */}
                <span className="paper-vocabulary-count-screen">{section.items.length}</span>
                <span className="paper-vocabulary-count-print">{section.items.filter(checkedOf).length}</span>
              </h2>}
              <RowList className="paper-vocabulary-list">
                {section.items.map((item) => (
                  <VocabularyRow key={item.entryId} item={item} paperId={paperId} shownCategory={section.category}
                    checked={checkedOf(item)} onToggle={() => toggle(item)} />
                ))}
              </RowList>
            </section>
          ))}
        </>}
        </>}
      </main>
    </div>
  )
}
