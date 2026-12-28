import { capsuleGroups, firstToken } from './capsuleGroups'
import type { CapsuleGroup as CapsuleGroupModel } from './capsuleGroups'
import { CapsuleGroup } from './CapsuleGroup'
import type { MissingRelation } from './relationGeometry'
import { LABEL_TOP_SPACE } from './annotationLayout'
import { placeDecorations } from './measureAnnotations'
import { quietTokens, tokenStates, underlineOf } from './sentencePaint'
import type { TokenState } from './sentencePaint'
import type { SentenceBubble } from './sentenceCardView'
import { createPortal } from 'react-dom'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import { coverage, unitDisplayLabel, unitText, voiceLine } from '../../../../../../shared/sentence-analysis/derive.mjs'
import type { Difficulty, FocusState, LayoutItem, SentenceAnalysisV1, Unit } from '../../../../../../shared/sentence-analysis/types.d.mts'
import { ChevronRight } from '../../../../icons'
import { RelationLayer } from './RelationLayer'
import { BeforeReorder, playReorder, takeSnapshot } from './restoreMotion'
import type { SentenceSnapshot } from './restoreMotion'
import { syncHoveredLines } from './underlines'
import type { GrammarFilter } from './underlines'
import { ConnectorMarker } from './ConnectorMarker'
import { connectorAt, visibleConnectors, canEnterUnit, sentenceHit, hasPersistentLabel, namedByLegend, persistentLabelUnits, capsuleLabel, visibleRoleUnits, outgoingRelations, lineRole, matchesGrammarFilter } from './sentencePresentation'
import { unitFormPart } from '../../../../../../shared/sentence-analysis/enums.mjs'

/** 胶囊的宽：12px 的字加两边留白。里层那个词离得够开，两枚各站各的，不用连在一起。 */
const capsuleWidth = (label: string) => [...label].length * 12 + 16
const NUDGE = 12

/** 连着写的两枚胶囊里，里层的词其实离得够远、或者已经换了行的：名字应该放在它自己的词上方。 */
function standApart(root: HTMLElement, groups: CapsuleGroupModel[], analysis: SentenceAnalysisV1) {
  const place = (unit: Unit) => root.querySelector(`[data-sa-token="${firstToken(unit)}"]`)?.getClientRects()[0]
  const scale = root.getBoundingClientRect().width / root.offsetWidth || 1
  const apart: string[] = []
  for (const group of groups) {
    if (group.kind !== 'nested') continue
    let outer = group.units[0]
    for (const unit of group.units.slice(1)) {
      const from = place(outer)
      const to = place(unit)
      if (from && to && (Math.abs(to.top - from.top) > 8
        || (to.left - from.left) / scale >= capsuleWidth(capsuleLabel(analysis, outer, true)) - NUDGE)) apart.push(unit.id)
      outer = unit
    }
  }
  return apart.join()
}

/** 一句讲解分两半（「；」前后），窄的时候在两半之间换行，不把半句话拆开。 */
function Explanation({ text }: { text: string }) {
  return <span className="sa-bubble-body">{text.split(/(?<=；)/).map(half => <span key={half} className="sa-bubble-half">{half}</span>)}</span>
}

// Outlives the strip's slowest fade-out (--sa-base, 160ms) before the echo unmounts.
const ECHO_MS = 200

export function AnnotatedSentence({
  analysis,
  focus,
  mainActive,
  logicalSubjectActive,
  onToggleLogicalSubject,
  selectedRole,
  scopeId,
  onEnter,
  onBack,
  onSelect,
  onReset,
  onMove,
  keyboard,
  onKeyboard,
  locate,
  layout,
  layoutKey,
  flags,
  openFlagId,
  onFlag,
  bubble,
  onBubbleAction,
  detailHost,
  localRestoreScopeId,
  onRelayout,
}: {
  analysis: SentenceAnalysisV1
  focus: FocusState
  mainActive: boolean
  logicalSubjectActive: boolean
  onToggleLogicalSubject: () => void
  selectedRole: GrammarFilter | null
  scopeId: string | null
  onEnter: (unitId: string) => void
  onBack: () => void
  onSelect: (unitId: string) => void
  onReset: () => void
  onMove: (focus: FocusState) => void
  keyboard: boolean
  onKeyboard: (value: boolean) => void
  locate?: number
  layout: LayoutItem[]
  layoutKey: string
  flags: Difficulty[]
  openFlagId: string | null
  onFlag: (flagId: string) => void
  bubble: SentenceBubble | null
  onBubbleAction: () => void
  detailHost: HTMLDivElement | null
  localRestoreScopeId: string | null
  /** 换了宽度、字号或字体，原句重新排好之后叫一声，卡片按新的高度定框。 */
  onRelayout: () => void
}) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const sentenceRef = useRef<HTMLDivElement>(null)
  const reserveRef = useRef<HTMLDivElement>(null)
  const geometryRef = useRef({ width: 0, fontSize: '', top: LABEL_TOP_SPACE, line: 0, lifts: new Map<string, number>(), source: analysis.source, captured: false,
    resting: new Map<string, { top: number; line: number; lifts: Map<string, number> }>() })
  const dragRef = useRef({ x: 0, y: 0, moved: false })
  const beforeRef = useRef<SentenceSnapshot | null>(null)
  const [hover, setHover] = useState<number | null>(null)
  const [settled, setSettled] = useState(0)
  const activeFlag = flags.find(flag => flag.id === openFlagId) || null
  const states = tokenStates(analysis, focus, hover, selectedRole, mainActive, scopeId, logicalSubjectActive, activeFlag, bubble?.key === 'crux')
  const quiet = quietTokens(analysis, scopeId, mainActive)
  const focusId = focus.kind === 'unit' ? focus.unitId : ''
  const logicalSubjectIds = new Set(focusId ? outgoingRelations(analysis, focusId)
    .filter(relation => relation.kind === 'logical-subject' && relation.certainty === 'certain')
    .flatMap(relation => relation.to) : [])
  const logicalSubjectText = analysis.units.filter(unit => logicalSubjectIds.has(unit.id) && coverage(analysis, unit.id).size)
    .map(unit => unitText(analysis, unit)).join('、')
  const [missing, setMissing] = useState({ unitId: '', lines: [] as MissingRelation[] })
  const onMissingRelations = useCallback((unitId: string, lines: MissingRelation[]) => {
    setMissing(previous => previous.unitId === unitId && JSON.stringify(previous.lines) === JSON.stringify(lines) ? previous : { unitId, lines })
  }, [])
  const fallbackLines = missing.unitId === focusId ? missing.lines : []
  const focusedUnit = analysis.units.find(unit => unit.id === focusId)
  const visibleUnits = visibleRoleUnits(analysis, scopeId)
  const persistentUnits = persistentLabelUnits(analysis, scopeId)
  const connectors = new Set(visibleConnectors(analysis, scopeId).map(unit => unit.id))
  // A selected structure shows its own range line too, so the legend's stroke
  // for that role is always findable even when a capsule names it.
  const activeUnits = focusedUnit && lineRole(focusedUnit) ? [focusedUnit]
    : visibleUnits.filter(unit => lineRole(unit) && focus.kind === 'main' && selectedRole && matchesGrammarFilter(unit, selectedRole))
  // A voice line already names the logical subject and lights it.
  const subjectAction = Boolean(focusedUnit && !bubble?.flagId && logicalSubjectText && !voiceLine(analysis, focusedUnit))
  // The relation line fills an otherwise empty explanation; a logical-subject
  // action or a relation the arrows could not draw already fills it.
  const relationText = bubble && !bubble.flagId && !bubble.model.body && !subjectAction && !fallbackLines.length
    ? bubble.model.relation || '' : ''
  const formText = focusedUnit && !bubble?.flagId ? unitFormPart(focusedUnit) : ''
  const meaningfulBubble = bubble && (bubble.flagId || bubble.model.body || relationText || bubble.model.restore || bubble.model.uncertain) ? bubble : null
  // Tokens of a selected component that has an inner layer: clicking one of
  // them again goes one layer deeper. 看内部 always ends the explanation line.
  const deeper = focusedUnit && !bubble?.flagId && !bubble?.restored && focusId !== scopeId
    && canEnterUnit(analysis, focusId) ? coverage(analysis, focusId) : null
  // 名字只写一处：胶囊已经写着的，说明栏不重复；别的成分（主语、谓语、普通短语…）名字都在说明栏开头。
  // 只有一个名字可说、左边图例又正好亮着它时，右边不重复。
  // 并列的第二枚胶囊只写 ②，全名也在说明栏。
  const named = Boolean(focusedUnit && hasPersistentLabel(analysis, focusedUnit)
    && (focusId === scopeId || capsuleLabel(analysis, focusedUnit, false) === capsuleLabel(analysis, focusedUnit, true)))
  const enterAction = Boolean(deeper)
  const nameElsewhere = named || namedByLegend(analysis, focusedUnit)
  const detail = meaningfulBubble || (focusedUnit && !bubble?.flagId && (!nameElsewhere || fallbackLines.length || subjectAction || formText || enterAction) ? {
    key: `unit:${focusId}`, unitId: focusId, flagId: null, restored: false,
    model: { title: unitDisplayLabel(analysis, focusedUnit), body: '', uncertain: false, restore: null },
  } : null)
  const plainLayout = !scopeId && !layoutKey && focus.kind === 'main' && !openFlagId && (!detail || detail.key === 'crux')
  // 收短那句说明是这一步自带的，不算点中了什么。
  const restingDetail = Boolean(bubble?.resting)
  const showDetailTitle = Boolean(detail && !detail.flagId && (focusedUnit && !named || detail.key === 'crux'))
  const tokens = analysis.tokens
  // 点中什么都不添胶囊、不挪胶囊：句子上方只有本来就在的那几枚。
  const [apart, setApart] = useState('')
  const { joined, groupsAt } = useMemo(() => {
    // 进到里面，这一层的名字在卡头的路径上；平时就有胶囊的照旧，平时没有的不为它添一枚。
    const localAnchor = analysis.units.find(unit => unit.id === scopeId && hasPersistentLabel(analysis, unit))
    const shownTokens = new Set(layout.flatMap(item => item.kind === 'token' && !item.struck ? [item.index] : []))
    const labels = [...persistentLabelUnits(analysis, scopeId), ...(localAnchor ? [localAnchor] : [])]
      .filter(unit => unit.id !== localRestoreScopeId && shownTokens.has(firstToken(unit)))
    return { joined: capsuleGroups(analysis, labels, scopeId).at,
      groupsAt: capsuleGroups(analysis, labels, scopeId, new Set(apart ? apart.split(',') : [])).at }
  }, [analysis, scopeId, layout, localRestoreScopeId, apart])
  const frame = new Set(analysis.units.filter((unit) => unit.role === 'cleft-frame').flatMap((unit) => [...coverage(analysis, unit.id)]))

  // Reflow changes annotation lanes even if the analysis/focus stayed the same.
  useLayoutEffect(() => {
    const root = sentenceRef.current
    if (!root) return
    let frame = 0
    const schedule = () => {
      // 词还在走时量到的是半路上的位置；走完那一下会重新排一次。
      if (root.dataset.saMoving !== undefined) return
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => setSettled(count => count + 1))
    }
    const observer = new ResizeObserver(schedule)
    observer.observe(root)
    // New glyph widths can move words to other lines at the same width.
    const fontsReady = () => { geometryRef.current.width = 0; schedule() }
    document.fonts?.addEventListener('loadingdone', fontsReady)
    return () => {
      observer.disconnect()
      document.fonts?.removeEventListener('loadingdone', fontsReady)
      cancelAnimationFrame(frame)
    }
  }, [])

  useLayoutEffect(() => {
    const root = sentenceRef.current
    const wrap = wrapRef.current
    if (!root || !wrap) return
    const fontSize = getComputedStyle(root).fontSize
    const newLayout = geometryRef.current.width !== root.offsetWidth || geometryRef.current.fontSize !== fontSize
      || geometryRef.current.source !== analysis.source
    if (newLayout) {
      geometryRef.current = { width: root.offsetWidth, fontSize, top: LABEL_TOP_SPACE, line: 0, lifts: new Map(), source: analysis.source, captured: false, resting: new Map() }
    }
    wrap.style.minHeight = ''
    // Each reading state (layer, substitution) has a resting layout with
    // nothing selected; a selection inside it is locked to that frame.
    const stateKey = `${scopeId || ''}|${layoutKey || ''}`
    const resting = !focusId && !mainActive && !selectedRole && !logicalSubjectActive && !openFlagId && (!detail?.key || restingDetail)
    const frame = geometryRef.current.resting.get(stateKey)
    const spread = standApart(root, [...joined.values()].flat(), analysis)
    if (spread !== apart) setApart(spread)
    const lifts = placeDecorations(root, wrap, reserveRef.current, frame && !resting
      ? { ...frame, locked: true }
      // 撑开的行是按行首那个词记的；词重排以后行首换了人，得重新量。
      : { top: geometryRef.current.top, line: geometryRef.current.line, lifts: layoutKey ? new Map() : geometryRef.current.lifts, locked: false })
    // 胶囊还要再分一次家，这一趟量出来的不作数。
    if (spread === apart && resting && !frame) {
      geometryRef.current.resting.set(stateKey, { top: Number.parseFloat(wrap.style.paddingTop), line: Number.parseFloat(root.style.lineHeight), lifts })
    }
    // The baseline is the plain sentence only. Capturing it inside a layer, a
    // selection or a substitution would keep that transient space after return.
    if (spread === apart && !geometryRef.current.captured && plainLayout) {
      geometryRef.current.top = Number.parseFloat(wrap.style.paddingTop)
      geometryRef.current.line = Number.parseFloat(root.style.lineHeight)
      geometryRef.current.lifts = lifts
      geometryRef.current.captured = true
    }
    if (reserveRef.current) reserveRef.current.style.height = '0px'

    if (newLayout) onRelayout()
  }, [analysis, joined, apart, scopeId, focusId, mainActive, selectedRole, logicalSubjectActive, layoutKey,
    settled, flags, openFlagId, detail?.key, detail?.model.body, detail?.model.title,
    detail?.model.uncertain, detail?.model.restore?.label, detail?.restored, restingDetail, showDetailTitle, missing, plainLayout, onRelayout])

  // Runs only when the order changes, so hovering mid-move does not cut it short.
  // After placement above: words are measured where they will rest.
  useLayoutEffect(() => {
    const before = beforeRef.current
    beforeRef.current = null
    if (!before || !sentenceRef.current || !wrapRef.current) return undefined
    return playReorder(sentenceRef.current, wrapRef.current, before, () => setSettled(count => count + 1)) || undefined
  }, [layoutKey])

  // Hover changes paint only; it must not rerun label placement or resize the card.
  useLayoutEffect(() => {
    const root = sentenceRef.current
    if (!root) return
    const tokenNodes = [...root.querySelectorAll<HTMLElement>('[data-sa-token]')]
    const groups = new Map<string, HTMLElement[]>()
    for (const token of tokenNodes) {
      token.dataset.edge = ''
      if (!token.dataset.saState) continue
      const rect = token.getClientRects()[0]
      if (!rect) continue
      const key = `${token.dataset.saState}:${token.dataset.saBlock}:${Math.round(rect.top)}`
      groups.set(key, [...(groups.get(key) || []), token])
    }
    for (const list of groups.values()) {
      list.sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
      if (list.length === 1) list[0].dataset.edge = 'both'
      else {
        list[0].dataset.edge = 'start'
        list[list.length - 1].dataset.edge = 'end'
      }
    }
    syncHoveredLines(root)
  })

  const onPointerDown = (event: ReactPointerEvent) => {
    dragRef.current = { x: event.clientX, y: event.clientY, moved: false }
  }
  const onPointerMove = (event: ReactPointerEvent) => {
    if (event.buttons === 0) return
    if (Math.hypot(event.clientX - dragRef.current.x, event.clientY - dragRef.current.y) > 4) dragRef.current.moved = true
  }
  const select = (unitId: string | null) => {
    if (!unitId) return
    onKeyboard(false)
    onSelect(unitId)
  }

  const flagsAt = new Map<number, Difficulty[]>()
  for (const flag of flags) {
    const unit = analysis.units.find((item) => item.id === flag.unitId)
    // 「真正主语」已经写在词上方的标签里，词下方不再挂一个同名的。
    if (!unit || (persistentUnits.includes(unit) && capsuleLabel(analysis, unit, false) === flag.label)) continue
    // A word-level flag sits under the words it explains.
    const first = flag.highlightSpans?.length ? flag.highlightSpans[0].start : firstToken(unit)
    // 同一个词下已经挂了一枚，被拆开的成分就挂到它的后半截下面，不让第二枚跑到别的词底下。
    const later = unit.spans.map(span => span.start).filter(start => start > first).at(-1)
    const index = flagsAt.has(first) && later !== undefined ? later : first
    flagsAt.set(index, [...(flagsAt.get(index) || []), flag])
  }

  const localScope = localRestoreScopeId ? analysis.units.find(unit => unit.id === localRestoreScopeId) : null
  const localStart = localScope ? Math.min(...localScope.spans.map(span => span.start)) : -1
  const localEnd = localScope ? Math.max(...localScope.spans.map(span => span.end)) : -1
  const startPosition = localScope ? layout.findIndex(item => item.kind === 'insert' || item.index >= localStart) : -1
  const endPosition = localScope ? layout.findIndex((item, position) => position >= startPosition && item.kind === 'token' && item.index >= localEnd) : -1
  const beforePieces: ReactNode[] = []
  const localPieces: ReactNode[] = []
  const afterPieces: ReactNode[] = []
  let previousState: TokenState | undefined
  layout.forEach((item, position) => {
    const pieces = !localScope || position < startPosition ? beforePieces
      : endPosition >= 0 && position >= endPosition ? afterPieces : localPieces
    const itemState = item.kind === 'token' ? states.get(item.index) : previousState
    if (item.gap) {
      const gapState = previousState && itemState && previousState.state === itemState.state && previousState.block === itemState.block ? itemState : null
      pieces.push(<span key={`gap-${position}`} className="sa-gap" data-sa-state={gapState?.state}>{item.gap}</span>)
    }
    const shownText = (value: string) => (item.capitalize ? value[0].toUpperCase() + value.slice(1) : value)
    if (item.kind === 'insert') {
      pieces.push(
        <ins key={`ins-${position}`} className="sa-inserted" data-sa-inserted="">
          {shownText(item.text)}
        </ins>,
      )
      return
    }
    const index = item.index
    const token = tokens[index]
    const struck = Boolean(item.struck)
    const tokenState = struck ? undefined : states.get(index)
    previousState = tokenState
    const line = struck ? null : underlineOf(analysis, index, activeUnits, scopeId)
    const candidate = struck ? null : connectorAt(analysis, index)
    const connector = candidate && connectors.has(candidate.id) ? candidate : null
    const groups = struck ? [] : groupsAt.get(index) || []
    const tokenFlags = struck ? [] : flagsAt.get(index) || []
    const word = item.lowercase ? token.text[0].toLowerCase() + token.text.slice(1) : token.text
    pieces.push(
      <span
        key={`token-${index}`}
        className="sa-token"
        data-sa-token={index}
        data-sa-line={line?.kind}
        data-sa-line-unit={line?.unitId}
        data-sa-line-active={line?.active ? '' : undefined}
        data-sa-connector={connector ? '' : undefined}
        data-sa-frame={frame.has(index) ? '' : undefined}
        data-sa-struck={struck ? '' : undefined}
        data-quiet={quiet.has(index) ? '' : undefined}
        data-sa-deeper={deeper?.has(index) ? '' : undefined}
        data-sa-state={tokenState?.state}
        data-sa-block={tokenState?.block}
        data-keyboard={keyboard && tokenState?.state === 'focused' && focus.kind === 'unit' ? 'true' : undefined}
        onMouseEnter={() => setHover(index)}
      >
        {shownText(word)}
        {connector && connector.spans.some(span => span.start === index) ? <ConnectorMarker analysis={analysis} connector={connector} focus={focus} onSelect={select} /> : null}
        {groups.map(group => <CapsuleGroup key={`${group.kind}:${group.units[0].id}`} group={group}
          analysis={analysis} focusId={focusId} scopeId={scopeId} onSelect={select} onBack={onBack}
          onHover={() => setHover(null)} />)}
        {/* Always rendered when present: adding an element later would split the
            text run and nudge the kerning of the words after it. */}
        {tokenFlags.length > 0 ? (
          <span className="sa-under" data-sa-decoration="">
            {tokenFlags.map((flag) => (
              <button
                key={flag.id}
                type="button"
                className="sa-flag"
                data-sa-flag={flag.id}
                data-current={openFlagId === flag.id ? 'true' : undefined}
                aria-label={`难点：${flag.label}`}
                aria-expanded={openFlagId === flag.id}
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => {
                  event.stopPropagation()
                  onKeyboard(false)
                  onFlag(flag.id)
                }}
              >
                {flag.label}
              </button>
            ))}
          </span>
        ) : null}
      </span>,
    )
  })

  const pieces = localScope ? [...beforePieces,
    <span key="local-restore" className="sa-local-restore" role="group" aria-label="局部还原">
      <span className="sa-restore-controls" data-sa-decoration="" onClick={event => event.stopPropagation()}>
        <span className="sa-local-restore-label">局部还原</span>
        <button type="button" className="sa-local-action" onMouseDown={event => event.preventDefault()}
          onClick={() => select(localScope.id)}>{capsuleLabel(analysis, localScope, true)}</button>
        {canEnterUnit(analysis, localScope.id) ? <button type="button" className="sa-local-action" aria-label="看内部成分"
          onMouseDown={event => event.preventDefault()} onClick={() => onEnter(localScope.id)}>看内部<ChevronRight size={14} /></button> : null}
        <button type="button" className="sa-local-action" aria-label="收起局部还原"
          onMouseDown={event => event.preventDefault()} onClick={onBubbleAction}>← 原句</button>
      </span>{localPieces}
    </span>, ...afterPieces] : beforePieces

  const detailContent = detail ? (
    <>
      {showDetailTitle ? <span className="sa-bubble-title">{detail.model.title}</span> : null}
      {formText && !showDetailTitle ? <span className="sa-bubble-title sa-bubble-form">{formText}</span> : null}
      {detail.model.uncertain ? <span className="sa-bubble-unsure">不确定</span> : null}
      {detail.model.body ? <Explanation text={detail.model.body} /> : null}
      {relationText ? <Explanation text={relationText} /> : null}
      {/* One explanation at a time: relation text only fills an otherwise empty line. */}
      {detail.model.body ? null : fallbackLines.map(item => <Explanation key={item.relationId + ':' + item.targetId} text={item.text} />)}
      {detail.model.restore ? (
        <button
          type="button"
          className="sa-bubble-action"
          aria-pressed={detail.restored}
          onMouseDown={(event) => event.preventDefault()}
          onClick={onBubbleAction}
        >
          {detail.restored ? (detail.model.restore.kindLabel === '代入先行词' ? '收起代入' : '看原句') : detail.model.restore.label}
        </button>
      ) : null}
      {subjectAction && !detail.flagId ? (
        <button
          type="button"
          className="sa-bubble-action sa-subject-action"
          aria-pressed={logicalSubjectActive}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => { event.stopPropagation(); onToggleLogicalSubject() }}
        >
          逻辑主语：{logicalSubjectText}
        </button>
      ) : null}
      {/* 往里走紧跟在讲解后面；往外走只有一处，卡头的路径。 */}
      {enterAction ? (
        <button type="button" className="sa-bubble-action sa-layer-btn sa-enter-action" aria-label="看内部成分"
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => { event.stopPropagation(); onEnter(focusId) }}>
          看内部<ChevronRight size={14} />
        </button>
      ) : null}
    </>
  ) : null
  // Words never leave the strip at once: the last explanation stays as an inert
  // echo and fades out, with the fill when nothing follows, under the next text
  // on a switch.
  const lastDetailRef = useRef<{ key: string; content: ReactNode }>({ key: '', content: null })
  const [echo, setEcho] = useState<{ id: number; content: ReactNode; swap: boolean } | null>(null)
  const detailKey = detail?.key || ''
  // Runs before the ref below is refreshed, so it still sees the words that were on screen.
  useLayoutEffect(() => {
    const last = lastDetailRef.current
    if (last.key) setEcho((previous) => ({ id: (previous?.id || 0) + 1, content: last.content, swap: Boolean(detailKey) }))
  }, [detailKey])
  useLayoutEffect(() => {
    lastDetailRef.current = { key: detailKey, content: detailContent }
  })
  useEffect(() => {
    if (!echo) return undefined
    const timer = window.setTimeout(() => setEcho(null), ECHO_MS)
    return () => window.clearTimeout(timer)
  }, [echo])

  return (
    <div ref={wrapRef} className="sa-sentence-wrap"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onClick={(event) => {
        if (!(event.target as HTMLElement).closest('[data-sa-token], .sa-bubble, .sa-local-restore') && !dragRef.current.moved && window.getSelection()?.isCollapsed) {
          setHover(null)
          onReset()
        }
      }}>
      <BeforeReorder layoutKey={layoutKey} take={() => { beforeRef.current = sentenceRef.current && takeSnapshot(sentenceRef.current) }} />
      <div
        ref={sentenceRef}
        className="sa-sentence"
        data-local-restore={localScope ? '' : undefined}
        tabIndex={0}
        role="group"
        aria-label="句子结构，使用方向键浏览"
        data-sa-focus={focus.kind === 'main' ? 'main' : focus.unitId}
        data-sa-focus-form={focus.kind === 'unit' ? analysis.units.find((unit) => unit.id === focus.unitId)?.form : undefined}
        data-sa-restored={layoutKey || undefined}
        onMouseLeave={() => setHover(null)}
        onClick={(event) => {
          const selection = window.getSelection()
          if (dragRef.current.moved || (selection && !selection.isCollapsed && sentenceRef.current?.contains(selection.anchorNode))) return
          if ((event.target as HTMLElement).closest('[data-sa-label], [data-sa-flag], .sa-ink-connector')) return
          const token = (event.target as HTMLElement).closest<HTMLElement>('[data-sa-token]')
          if (!token) return
          const index = Number(token.dataset.saToken)
          if (deeper?.has(index)) {
            const inner = sentenceHit(analysis, index, focusId)
            onEnter(focusId)
            if (inner && inner !== focusId) select(inner)
            return
          }
          select(sentenceHit(analysis, index, scopeId))
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return
          if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
          event.preventDefault()
          onKeyboard(true)
          const ordered = [...new Map([...visibleUnits, ...persistentUnits].map(unit => [unit.id, unit])).values()].sort((a, b) => firstToken(a) - firstToken(b))
          const current = focus.kind === 'unit' ? ordered.findIndex(unit => unit.id === focus.unitId) : -1
          const step = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1
          const target = event.key === 'Home' ? ordered[0] : event.key === 'End' ? ordered.at(-1)
            : ordered[(current + step + ordered.length) % ordered.length]
          if (target) onMove({ kind: 'unit', unitId: target.id })
        }}
        onCopy={(event) => {
          const selection = window.getSelection()
          if (!selection || selection.rangeCount === 0 || !sentenceRef.current) return
          const range = selection.getRangeAt(0)
          if (!sentenceRef.current.contains(range.commonAncestorContainer)) return
          const fragment = range.cloneContents()
          fragment.querySelectorAll('[data-sa-decoration]').forEach((node) => node.remove())
          event.clipboardData?.setData('text/plain', fragment.textContent || '')
          event.preventDefault()
        }}
      >
        <RelationLayer sentenceRef={sentenceRef} analysis={analysis} focus={focus} selectedRole={selectedRole} quiet={quiet} locate={locate} repaint={`${layoutKey}:${settled}:${mainActive}:${logicalSubjectActive}:${openFlagId}`} showRelations={!activeFlag?.highlightSpans} onMissingRelations={onMissingRelations} />
        {pieces}
      </div>
      <div ref={reserveRef} className="sa-detail-reserve" aria-hidden="true" />
      {/* One resident strip per sentence: it never appears, moves or resizes, so
          a selection reads as its text updating rather than a box arriving. */}
      {detailHost ? createPortal(
        <div className="sa-detail-strip">
        {echo ? (
          <div key={echo.id} className="sa-bubble-echo" data-swap={echo.swap ? '' : undefined} aria-hidden="true" inert>{echo.content}</div>
        ) : null}
        {detail ? (
        <div key={detail.key} className="sa-bubble sa-bubble-docked" data-placed="" data-sa-bubble="" aria-label={detail.model.title}>
          {detailContent}
        </div>
        ) : null}
        </div>, detailHost
      ) : null}
    </div>
  )
}
