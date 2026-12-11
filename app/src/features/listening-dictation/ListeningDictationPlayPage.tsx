// 课堂播放页（BUB-483）：老师投屏放听写单的录音。页面只有句号和走控，不出原文；
// 点「显示答案」才去取整份（含原文和答案），只显示当前这一句。
import { QRCodeSVG } from 'qrcode.react'
import { useCallback, useEffect, useState } from 'react'
import { Eye, EyeOff, ListMusic } from '../../icons'
import { Button } from '../../shared-ui/Button'
import { EmptyState } from '../../shared-ui/EmptyState'
import { Notice } from '../../shared-ui/Notice'
import { pageColumnProps } from '../../shared-ui/pageColumnProps'
import { surfaceProps } from '../../shared-ui/surfaceProps'
import { DictationError, dictationStudentUrl, readDictationDetail, readDictationPlay, type DictationDetail, type DictationPlay, type DictationSheetItem } from './api'
import { RunnerSettingsFields, SentenceStrip, Transport } from './DictationStage'
import { phaseText, readRunnerSettings, useDictationRunner, writingSeconds, type RunnerSettings } from './dictationRunner'
import './listeningDictation.css'

/** 当前句的答案：原文里挖空的地方加粗；整句听写整句就是答案。 */
function AnswerLine({ item }: { item: DictationSheetItem }) {
  const parts: { text: string; blank: boolean; alternative?: string }[] = []
  let at = 0
  for (const blank of item.blanks) {
    if (blank.from > at) parts.push({ text: item.text.slice(at, blank.from), blank: false })
    parts.push({ text: item.text.slice(blank.from, blank.to), blank: true, alternative: blank.alternative })
    at = blank.to
  }
  if (at < item.text.length) parts.push({ text: item.text.slice(at), blank: false })
  return (
    <p className="listening-dictation-answer-text" lang="en">
      {parts.map((part, index) => part.blank
        ? <strong key={index}>{part.text}{part.alternative ? <span className="listening-dictation-alternative"> / {part.alternative}</span> : null}</strong>
        : <span key={index}>{part.text}</span>)}
    </p>
  )
}

export function ListeningDictationPlayPage({ id }: { id: string }) {
  const [data, setData] = useState<DictationPlay | null>(null)
  const [problem, setProblem] = useState<'missing' | 'error' | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [audio, setAudio] = useState<HTMLAudioElement | null>(null)
  const [settings, setSettings] = useState<RunnerSettings>(readRunnerSettings)
  // 答案只对点开时那一句：换句就收起来，老师要再点一次，学生不会在放下一句时先看到。
  const [answerFor, setAnswerFor] = useState<number | null>(null)
  const [detail, setDetail] = useState<DictationDetail | null>(null)
  const [detailProblem, setDetailProblem] = useState(false)
  const items = data?.items ?? []
  const { runner, state } = useDictationRunner(audio, items)

  useEffect(() => {
    const controller = new AbortController()
    readDictationPlay(id, controller.signal).then(result => {
      if (!controller.signal.aborted) setData(result)
    }).catch(error => {
      if (controller.signal.aborted) return
      setProblem(error instanceof DictationError && (error.status === 404 || error.status === 409) ? 'missing' : 'error')
    })
    return () => controller.abort()
  }, [id, attempt])

  const showAnswer = answerFor === state.index
  const revealAnswer = useCallback(() => {
    if (showAnswer) return setAnswerFor(null)
    setAnswerFor(state.index)
    if (detail) return
    setDetailProblem(false)
    readDictationDetail(id).then(setDetail, () => setDetailProblem(true))
  }, [detail, id, showAnswer, state.index])

  const changeSettings = (next: RunnerSettings) => {
    setSettings(next)
    runner?.setSettings(next)
  }

  // 键盘（投屏时老师用翻页笔/键盘）：空格 放/停，← → 上下句，R 再听一遍。输入框里不管。
  useEffect(() => {
    if (!runner) return
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (event.altKey || event.ctrlKey || event.metaKey || target?.closest('input, textarea, select, [contenteditable="true"]')) return
      const running = ['cue', 'playing', 'between', 'writing'].includes(runner.getState().phase)
      if (event.key === ' ' && !target?.closest('button')) {
        event.preventDefault()
        if (running) runner.pause()
        else if (runner.getState().phase === 'paused') runner.resume()
        else runner.start()
      } else if (event.key === 'ArrowRight' || event.key === 'PageDown') runner.go(runner.getState().index + 1)
      else if (event.key === 'ArrowLeft' || event.key === 'PageUp') runner.go(runner.getState().index - 1)
      else if (event.key === 'r' || event.key === 'R') runner.replay()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [runner])

  const current = items[state.index]
  const answerItem = detail?.sheet.items.find(item => item.no === current?.no)

  return (
    <div className="listening-dictation-page" data-surface-mode="classroom">
      <header className="listening-dictation-header">
        <a href="/" aria-label="返回獭石首页">獭石</a>
        <span>听句填词 · 课堂播放</span>
      </header>
      <main {...pageColumnProps('standard', 'listening-dictation-shell')}>
        {problem ? (
          problem === 'missing'
            ? <EmptyState otter="not-found">这份听写单找不到了，可能已经删掉，或者录音已经换了版本。</EmptyState>
            : <EmptyState otter="otter-sit" action={{ label: '重新加载', onClick: () => { setProblem(null); setAttempt(value => value + 1) } }}>听写单暂时打不开，过一会儿再试一次。</EmptyState>
        ) : !data ? (
          <div role="status" aria-busy="true" className="listening-dictation-loading"><ListMusic size={24} aria-hidden="true" />正在准备录音</div>
        ) : (
          <>
            <audio ref={setAudio} src={data.audio.url} preload="auto" />
            <section {...surfaceProps({ variant: 'sheet' }, 'listening-dictation-stage')} aria-labelledby="listening-dictation-title">
              <div className="listening-dictation-title-row">
                <h1 id="listening-dictation-title">{data.title}</h1>
                <span>{data.count} 句</span>
              </div>
              <div className="listening-dictation-now" aria-live="polite">
                <p className="listening-dictation-current">第 <strong>{current?.no ?? 1}</strong> 句<span> / {data.count}</span></p>
                <p className="listening-dictation-phase" data-phase={state.phase}>
                  {phaseText(state, settings, current)}
                  {state.phase === 'writing' && <strong className="listening-dictation-countdown">{state.remaining}</strong>}
                </p>
                {state.phase === 'writing' && current && (
                  <span className="listening-dictation-meter" aria-hidden="true">
                    <span style={{ transform: `scaleX(${state.remaining / writingSeconds(current, settings.gap, settings.rate)})` }} />
                  </span>
                )}
              </div>
              <SentenceStrip items={items} state={state} label="句号，点一下跳到这一句" onPick={index => runner?.go(index)} />
              {runner && <Transport runner={runner} state={state} items={items} />}
            </section>

            <section {...surfaceProps({ variant: 'board', padding: 'md' }, 'listening-dictation-answer')} aria-label="本句答案">
              <Button tone="strong" icon={showAnswer ? <EyeOff size={16} /> : <Eye size={16} />} disabled={state.phase === 'idle'} onClick={revealAnswer}>
                {showAnswer ? '收起答案' : '显示本句答案'}
              </Button>
              {showAnswer && (detailProblem
                ? <Notice kind="error" action={{ label: '再试一次', onClick: () => { setDetailProblem(false); readDictationDetail(id).then(setDetail, () => setDetailProblem(true)) } }}>答案没取到。</Notice>
                : !detail ? <p className="listening-dictation-muted" role="status">正在取答案</p>
                  : answerItem ? <AnswerLine item={answerItem} /> : null)}
            </section>

            <section {...surfaceProps({ variant: 'board', padding: 'md' }, 'listening-dictation-options')} aria-label="播放设置">
              <RunnerSettingsFields settings={settings} onChange={changeSettings} />
              <p className="listening-dictation-muted listening-dictation-keys">键盘：空格 放/停，← → 上一句/下一句，R 再听一遍。</p>
            </section>

            <StudentAccess id={id} />
          </>
        )}
      </main>
    </div>
  )
}

/** 学生扫码入口：来源卷公开了才给二维码；没公开时说清楚，不给一个扫了打不开的码。 */
function StudentAccess({ id }: { id: string }) {
  const [detail, setDetail] = useState<DictationDetail | null>(null)
  const [open, setOpen] = useState(false)
  const [failed, setFailed] = useState(false)
  const load = () => {
    setOpen(true)
    setFailed(false)
    if (!detail) readDictationDetail(id).then(setDetail, () => setFailed(true))
  }
  return (
    <section {...surfaceProps({ variant: 'board', padding: 'md' }, 'listening-dictation-access')} aria-label="学生扫码听">
      {!open ? (
        <Button tone="quiet" onClick={load}>给学生扫码自己听</Button>
      ) : failed ? (
        <Notice kind="error" action={{ label: '再试一次', onClick: load }}>没取到扫码地址。</Notice>
      ) : !detail ? (
        <p className="listening-dictation-muted" role="status">正在取扫码地址</p>
      ) : detail.publicReady ? (
        <div className="listening-dictation-qr">
          <QRCodeSVG value={dictationStudentUrl(detail.code)} size={168} marginSize={2} title="学生扫码听这份听写单" />
          <div>
            <p>学生扫码，在手机上一句一句听，可以重听。页面上没有原文。</p>
            <p className="listening-dictation-code">短码 <strong>{detail.code}</strong></p>
          </div>
        </div>
      ) : (
        <p className="listening-dictation-muted">这份听写单用到的卷子还没公开，学生暂时扫不开；卷子公开后这里会出二维码。</p>
      )}
    </section>
  )
}
