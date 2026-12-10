import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Button } from '../../shared-ui/Button'
import { Chip, ChipToggle } from '../../shared-ui/Chip'
import { TextAreaField, TextField } from '../../shared-ui/Field'
import { InfoButton } from '../../shared-ui/InfoButton'
import { Notice } from '../../shared-ui/Notice'
import type { ListeningSentence } from '../../domain/listeningAnalysis'
import {
  DICTATION_MODE_HINTS, DICTATION_WORD_KIND_HINTS, DICTATION_WORD_KINDS, compareDictation, dictationBlanks, dictationWords,
  type DictationMode, type DictationResult, type DictationWordKind,
} from '../../../../shared/listening-rec/dictation.mjs'
import { playListeningAudio } from '../paper-browse/ListeningSegmentPlayer'
import { leadInSeconds } from '../paper-browse/sentencePlayback'
import type { DictationCauseInfo, DictationSave } from './api'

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

type Saved = { id: string; cause: DictationCauseInfo }

const SLOW_RATE = 0.75

/**
 * 只播这一句：到句尾就停，速度还原成播放条原来的（playbackRate 和 defaultPlaybackRate 一起，
 * 不然还没加载的录音在 loadedmetadata 时会被播放器改回默认速度）。返回提前停的办法。
 * 句尾靠 rAF 看得准；页面在后台时 rAF 停了，timeupdate 兜底。
 */
function playClip(audio: HTMLAudioElement, { start, end }: { start: number; end: number }, rate: number, onStop: () => void) {
  let frame = 0
  let done = false
  const before = { rate: audio.playbackRate, defaultRate: audio.defaultPlaybackRate }
  const check = () => { if (audio.currentTime >= end) audio.pause() }
  const stop = () => {
    if (done) return
    done = true
    cancelAnimationFrame(frame)
    audio.removeEventListener('pause', stop)
    audio.removeEventListener('timeupdate', check)
    audio.defaultPlaybackRate = before.defaultRate
    audio.playbackRate = before.rate
    onStop()
  }
  const watch = () => {
    check()
    if (!done) frame = requestAnimationFrame(watch)
  }
  audio.currentTime = leadInSeconds(audio, start)
  audio.defaultPlaybackRate = rate
  audio.playbackRate = rate
  audio.addEventListener('pause', stop)
  audio.addEventListener('timeupdate', check)
  void playListeningAudio(audio).then(() => { if (!done) frame = requestAnimationFrame(watch) }).catch(stop)
  return () => { if (!done) { audio.pause(); stop() } }
}

const STATUS_WORDS: Partial<Record<string, string>> = { missed: '（漏了）', wrong: '（写错）', spelling: '（拼写小错）' }

export function DictationPanel({ target, audio, activate, defaultMode, save, onClose, onCompared }: {
  target: DictationTarget
  audio: HTMLAudioElement | null
  activate: (audio: HTMLAudioElement) => void
  defaultMode: DictationMode
  /** 登录了才记；分享页没有。 */
  save?: (dictation: DictationSave) => Promise<Saved>
  onClose: () => void
  /** 对照了（true）或重新写（false）：对照后原文可以露出来。 */
  onCompared?: (compared: boolean) => void
}) {
  const { sentence } = target
  // 挖不出空的句子（很少见）只能整句写。
  const [mode, setMode] = useState<DictationMode>(() => defaultMode === 'blanks' && !dictationBlanks(target.sentence.en).length ? 'sentence' : defaultMode)
  const [slow, setSlow] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [text, setText] = useState('')
  const [blanksTyped, setBlanksTyped] = useState<Record<number, string>>({})
  const [result, setResult] = useState<DictationResult | null>(null)
  const [unknown, setUnknown] = useState<string[]>([])
  const [saved, setSaved] = useState<Saved | null>(null)
  const [saveFailed, setSaveFailed] = useState(false)
  const words = useMemo(() => dictationWords(sentence.en), [sentence.en])
  const blanks = useMemo(() => new Set(dictationBlanks(sentence.en)), [sentence.en])
  const headingId = useId()
  const stopRef = useRef<() => void>(() => {})

  function play() {
    if (!audio) return
    stopRef.current()
    activate(audio)
    setPlaying(true)
    stopRef.current = playClip(audio, sentence.passes[0], slow ? SLOW_RATE : 1, () => {
      setPlaying(false)
      stopRef.current = () => {}
    })
  }

  useEffect(() => () => stopRef.current(), [])
  // 新开的面板还没对照：原文要遮住（换题再回来时上一次的「已对照」不算）。
  useEffect(() => { onCompared?.(false) }, [onCompared])

  // 一次一次排队存：第一次还没回来就点「不认识」，第二次要等拿到 id 再改同一条，不另插一条。
  const savingRef = useRef<Promise<string | undefined>>(Promise.resolve(undefined))
  function record(next: DictationResult, nextUnknown: string[], fresh: boolean) {
    if (!save) return
    setSaveFailed(false)
    savingRef.current = savingRef.current.then(async previous => {
      try {
        const result = await save({ ...target.source, sentenceId: sentence.id, id: fresh ? undefined : previous, mode, asked: next.asked,
          correct: next.correct, missed: next.missed, unknown: nextUnknown })
        setSaved(result)
        return result.id
      } catch {
        setSaveFailed(true)
        return fresh ? undefined : previous
      }
    })
  }

  function check() {
    stopRef.current()
    const next = mode === 'blanks' ? compareDictation(sentence.en, 'blanks', blanksTyped) : compareDictation(sentence.en, 'sentence', text)
    setResult(next)
    setUnknown([])
    setSaved(null)
    onCompared?.(true)
    record(next, [], true)
  }

  function toggleUnknown(word: string) {
    if (!result) return
    const next = unknown.includes(word) ? unknown.filter(item => item !== word) : [...unknown, word]
    setUnknown(next)
    record(result, next, false)
  }

  function again() {
    onCompared?.(false)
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

  return <section className="dictation" aria-labelledby={headingId}>
    <div className="dictation-head">
      <h3 id={headingId}>听写第 {target.questionNo} 题的原句</h3>
      <Button tone="subtle" size="sm" onClick={() => { stopRef.current(); onClose() }}>收起</Button>
    </div>
    <div className="dictation-controls">
      <Button tone="strong" size="sm" disabled={!audio} onClick={() => playing ? stopRef.current() : play()}>
        {playing ? '停' : result ? '再听' : '播放这句'}</Button>
      <ChipToggle pressed={slow} onClick={() => setSlow(value => !value)}>慢速</ChipToggle>
      {!result && <span className="dictation-modes" role="group" aria-label="听写方式">
        <ChipToggle pressed={mode === 'blanks'} onClick={() => setMode('blanks')}>挖空</ChipToggle>
        <ChipToggle pressed={mode === 'sentence'} onClick={() => setMode('sentence')}>整句</ChipToggle>
        <InfoButton question="两种听写有什么不同？" topic="听写方式">
          <p><b>挖空</b>：{DICTATION_MODE_HINTS.blanks}</p>
          <p><b>整句</b>：{DICTATION_MODE_HINTS.sentence}</p>
        </InfoButton>
      </span>}
    </div>

    {!result && (mode === 'sentence'
      ? <TextAreaField label="听到的句子" hideLabel rows={2} value={text} lang="en" placeholder="听到什么写什么"
        autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={event => setText(event.target.value)} />
      : <div className="dictation-sentence notebook-paper" lang="en">
        {words.map(word => blanks.has(word.index)
          ? <TextField key={word.index} label={`第 ${word.index + 1} 个词`} hideLabel size="sm" className="dictation-blank"
            style={{ inlineSize: `${Math.max(5, word.display.length + 3)}ch` }}
            value={blanksTyped[word.index] ?? ''} autoCapitalize="off" autoCorrect="off" spellCheck={false}
            onChange={event => setBlanksTyped(value => ({ ...value, [word.index]: event.target.value }))} />
          : <span key={word.index}>{word.display}{word.trail}</span>)}
      </div>)}

    {!result && <div className="dictation-controls">
      <Button tone="primary" size="sm" disabled={!typedAnything} onClick={check}>对照原句</Button>
    </div>}

    {result && <>
      <p className="dictation-sentence notebook-paper" lang="en">
        {result.words.map((word, index) => <span key={index} className="dictation-word" data-status={word.status}
          title={word.status === 'wrong' && word.typed ? `你写的：${word.typed}` : undefined}>
          {word.display}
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
      {target.wrong && saved && <p className="dictation-cause">
        <span className="notebook-muted">错因</span>
        <Chip>{saved.cause.label}</Chip>
        <InfoButton question="这是什么意思？" topic={saved.cause.label}><p>{saved.cause.hint}</p></InfoButton>
      </p>}
      {saveFailed && <Notice kind="error">没记上，结果只在这一页。</Notice>}
      <div className="dictation-controls">
        <Button tone="strong" size="sm" onClick={again}>再写一次</Button>
      </div>
    </>}
  </section>
}
