import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Button } from '../../shared-ui/Button'
import { Chip, ChipToggle } from '../../shared-ui/Chip'
import { TextAreaField, TextField } from '../../shared-ui/Field'
import { InfoButton } from '../../shared-ui/InfoButton'
import { Notice } from '../../shared-ui/Notice'
import { PlaybackIcon } from '../../icons/MotionIcons'
import type { ListeningSentence } from '../../domain/listeningAnalysis'
import {
  DICTATION_MODE_HINTS, DICTATION_WORD_KIND_HINTS, DICTATION_WORD_KINDS, compareDictation, dictationBlanks, dictationWords,
  type DictationMode, type DictationResult, type DictationWordKind,
} from '../../../../shared/listening-rec/dictation.mjs'
import { playSentence, SLOW_RATE } from './playSentence'
import { randomId } from '../../services/randomId.ts'
import type { DictationSave, DictationSaveState, SaveDictation } from './api'

/**
 * 听写证据句（Spec v2 第三刀）：只放这道题的证据原句，写下来再逐词对照。
 * 参考：LiTy 逐句重播、H5P Dictation 拼写小错不算错、扇贝「填空 / 拼写」两档、Field 的诊断式微听写。
 * 手机默认挖 2–4 个关键空（打整句太慢），电脑默认整句；两档随时换。
 * 对照后：漏的词按弱读功能词 / 数字 / 专名 / 实词标出；这道题答错时，服务器按高考词表给出错因。
 */

export type DictationTarget = {
  sentence: ListeningSentence
  questionNo: number
  /** 这道题这次答错了：对照后给错因。 */
  wrong: boolean
  source: Pick<DictationSave, 'paperId' | 'questionId' | 'sourceAssetVersion'>
}


const STATUS_WORDS: Partial<Record<string, string>> = { missed: '（漏了）', wrong: '（写错）', spelling: '（拼写小错）' }

export function DictationPanel({ target, audio, activate, defaultMode, save, onClose, onCompared, focus = false, backLabel = '回到讲评' }: {
  target: DictationTarget
  audio: HTMLAudioElement | null
  activate: (audio: HTMLAudioElement) => void
  defaultMode: DictationMode
  /** 登录了才记；分享页没有。 */
  save?: SaveDictation
  onClose: () => void
  /** 对照了（true）或重新写（false）：对照后原文可以露出来。 */
  onCompared?: (compared: boolean) => void
  /** 手机：整屏只做这一件事，大播放键，「对照原句」吸在底边。 */
  focus?: boolean
  /** focus 时回去的键怎么写。 */
  backLabel?: string
}) {
  const { sentence } = target
  // 挖不出空的句子（很少见）只能整句写。
  const [mode, setMode] = useState<DictationMode>(() => defaultMode === 'blanks' && !dictationBlanks(target.sentence.en).length ? 'sentence' : defaultMode)
  const [slow, setSlow] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [playFailed, setPlayFailed] = useState(false)
  const [text, setText] = useState('')
  const [blanksTyped, setBlanksTyped] = useState<Record<number, string>>({})
  const [result, setResult] = useState<DictationResult | null>(null)
  const [unknown, setUnknown] = useState<string[]>([])
  const [saved, setSaved] = useState<DictationSaveState | null>(null)
  const words = useMemo(() => dictationWords(sentence.en), [sentence.en])
  const blanks = useMemo(() => new Set(dictationBlanks(sentence.en)), [sentence.en])
  const headingId = useId()
  const stopRef = useRef<() => void>(() => {})

  function play() {
    if (!audio) return
    stopRef.current()
    activate(audio)
    setPlaying(true)
    setPlayFailed(false)
    stopRef.current = playSentence(audio, sentence.passes[0], slow ? SLOW_RATE : 1, clipResult => {
      setPlaying(false)
      setPlayFailed(clipResult === 'failed')
      stopRef.current = () => {}
    })
  }

  useEffect(() => () => stopRef.current(), [])
  // 新开的面板还没对照：原文要遮住（换题再回来时上一次的「已对照」不算）。
  useEffect(() => { onCompared?.(false) }, [onCompared])

  // 一次对照一个编号：之后点「不认识」改的是同一条。
  const savingId = useRef('')
  function record(next: DictationResult, nextUnknown: string[]) {
    const clientId = savingId.current
    save?.({ ...target.source, clientId, sentenceId: sentence.id, sentenceText: sentence.en, mode, asked: next.asked, correct: next.correct,
      missed: next.missed, unknown: nextUnknown }, state => {
      // 已经「再写一次」了，上一次的结果不再显示。
      if (savingId.current === clientId) setSaved(state)
    })
  }

  function check() {
    stopRef.current()
    const next = mode === 'blanks' ? compareDictation(sentence.en, 'blanks', blanksTyped) : compareDictation(sentence.en, 'sentence', text)
    setResult(next)
    setUnknown([])
    setSaved(null)
    onCompared?.(true)
    savingId.current = randomId()
    record(next, [])
  }

  function toggleUnknown(word: string) {
    if (!result) return
    const next = unknown.includes(word) ? unknown.filter(item => item !== word) : [...unknown, word]
    setUnknown(next)
    record(result, next)
  }

  function again() {
    onCompared?.(false)
    savingId.current = ''
    setResult(null)
    setUnknown([])
    setSaved(null)
    setText('')
    setBlanksTyped({})
  }

  const typedAnything = mode === 'blanks' ? Object.values(blanksTyped).some(value => value.trim()) : text.trim().length > 0
  const missedKinds = result ? Object.entries(DICTATION_WORD_KINDS)
    .map(([kind, label]) => [kind as DictationWordKind, label, result.missed.filter(item => item.kind === kind).length] as const)
    .filter(([, , count]) => count > 0) : []
  const missedWords = result ? [...new Set(result.missed.map(item => item.word))] : []

  // 今日听力对照后，大键让给「忘了 / 记得」（在外面），「再写一次」退到播放键那一排。
  const againBeside = focus && backLabel !== '回到讲评'

  return <section className="dictation" data-focus={focus || undefined} aria-labelledby={headingId}>
    <div className="dictation-head">
      <h3 id={headingId}>听写第 {target.questionNo} 题的原句</h3>
      <Button tone="subtle" size={focus ? 'md' : 'sm'} onClick={() => { stopRef.current(); onClose() }}>{focus ? backLabel : '收起'}</Button>
    </div>
    <div className="dictation-controls">
      {focus ? <Button tone={typedAnything || result ? 'solid' : 'primary'} size="pill" disabled={!audio} label={playing ? '停' : '播放这句'}
        icon={<PlaybackIcon playing={playing} size={24} variant="fill" />} onClick={() => playing ? stopRef.current() : play()} />
        : <Button tone="strong" size="sm" disabled={!audio} onClick={() => playing ? stopRef.current() : play()}>
        {playing ? '停' : result ? '再听' : '播放这句'}</Button>}
      <ChipToggle pressed={slow} onClick={() => setSlow(value => !value)}>慢速</ChipToggle>
      {!result && <span className="dictation-modes" role="group" aria-label="听写方式">
        <ChipToggle pressed={mode === 'blanks'} onClick={() => setMode('blanks')}>挖空</ChipToggle>
        <ChipToggle pressed={mode === 'sentence'} onClick={() => setMode('sentence')}>整句</ChipToggle>
        <InfoButton question="两种听写有什么不同？" topic="听写方式">
          <p><b>挖空</b>：{DICTATION_MODE_HINTS.blanks}</p>
          <p><b>整句</b>：{DICTATION_MODE_HINTS.sentence}</p>
        </InfoButton>
      </span>}
      {result && againBeside && <Button tone="subtle" size="md" onClick={again}>再写一次</Button>}
    </div>
    {playFailed && <Notice kind="error">{`录音没放出来，检查网络后点「${result ? '再听' : '播放这句'}」。`}</Notice>}

    {!result && (mode === 'sentence'
      ? <TextAreaField label="听到的句子" hideLabel rows={2} value={text} lang="en" placeholder="听到什么写什么"
        autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={event => setText(event.target.value)} />
      : <div className="dictation-sentence notebook-paper" lang="en">
        {words.map(word => <span key={word.index} className="dictation-token" data-glued={word.glued || undefined}>
          {word.lead}
          {blanks.has(word.index)
            ? <TextField label={`第 ${word.index + 1} 个词`} hideLabel size="sm" className="dictation-blank"
              style={{ inlineSize: `${Math.max(5, word.display.length + 3)}ch` }}
              value={blanksTyped[word.index] ?? ''} autoCapitalize="off" autoCorrect="off" spellCheck={false}
              onChange={event => setBlanksTyped(value => ({ ...value, [word.index]: event.target.value }))} />
            : word.shown}
          {word.trail}
        </span>)}
      </div>)}

    {!result && focus && <div className="dictation-bar">
      <Button tone={typedAnything ? 'primary' : 'strong'} size="pill" disabled={!typedAnything} onClick={check}>对照原句</Button>
    </div>}
    {!result && !focus && <div className="dictation-controls">
      <Button tone="primary" size="sm" disabled={!typedAnything} onClick={check}>对照原句</Button>
    </div>}

    {result && <>
      <p className="dictation-sentence notebook-paper" lang="en">
        {result.words.map((word, index) => <span key={index} className="dictation-token dictation-word" data-status={word.status} data-glued={word.glued || undefined}
          title={word.status === 'wrong' && word.typed ? `你写的：${word.typed}` : undefined}>
          {word.lead}{word.shown}
          {STATUS_WORDS[word.status] && <span className="visually-hidden" lang="zh">{STATUS_WORDS[word.status]}</span>}
          {word.status === 'wrong' && word.typed && <s className="dictation-typed">{word.typed}</s>}
          {word.trail}
        </span>)}
      </p>
      <p className="dictation-score">
        <b>听出 {result.correct} / {result.asked} 词</b>
        {missedKinds.length > 0 && <span className="notebook-muted"> · 漏 {missedKinds.map(([, label, count]) => `${label} ${count}`).join('、')}</span>}
        <InfoButton question="怎么算的？" topic="听写对照">
          <p>大小写和标点不算；I'm 和 I am、15 和 fifteen 算一样；拼错一两个字母算听出来了（虚线）。</p>
          <p>加粗下划线是漏写的，删除线是写成了别的词。</p>
          {missedKinds.length > 0 && <p>{missedKinds.map(([kind, label]) => `${label}：${DICTATION_WORD_KIND_HINTS[kind]}`).join('；')}。</p>}
        </InfoButton>
      </p>
      {save && missedWords.length > 0 && <div className="dictation-unknown" role="group" aria-label="本来就不认识的词">
        <span className="notebook-muted">不认识的点一下</span>
        {missedWords.map(word => <ChipToggle key={word} pressed={unknown.includes(word)} onClick={() => toggleUnknown(word)}>
          <span lang="en">{word}</span></ChipToggle>)}
      </div>}
      {target.wrong && saved?.status === 'saved' && saved.cause && <p className="dictation-cause">
        <span className="notebook-muted">错因</span>
        <Chip>{saved.cause.label}</Chip>
        <InfoButton question="这是什么意思？" topic={saved.cause.label}><p>{saved.cause.hint}</p></InfoButton>
      </p>}
      {saved?.status === 'pending' && <Notice kind="info">还没传上，联网后自动补传。</Notice>}
      {saved?.status === 'rejected' && <Notice kind="error">没记上，结果只在这一页。</Notice>}
      {!againBeside && <div className={focus ? 'dictation-bar' : 'dictation-controls'}>
        <Button tone="strong" size={focus ? 'pill' : 'sm'} onClick={again}>再写一次</Button>
        {focus && <Button tone="primary" size="pill" onClick={() => { stopRef.current(); onClose() }}>回到讲评</Button>}
      </div>}
    </>}
  </section>
}
