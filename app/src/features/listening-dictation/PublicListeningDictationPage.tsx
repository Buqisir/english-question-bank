// 学生扫码页（BUB-483）：不登录，一句一句听，可以重听、放慢。页面上没有原文、没有答案。
// 只读得到来源卷已公开的听写单；短码不对、已删、卷子没公开，看到的都是同一句「找不到」。
import { useEffect, useState } from 'react'
import { ListMusic } from '../../icons'
import { EmptyState } from '../../shared-ui/EmptyState'
import { pageColumnProps } from '../../shared-ui/pageColumnProps'
import { surfaceProps } from '../../shared-ui/surfaceProps'
import { DictationError, readPublicDictation, type DictationPlay } from './api'
import { RunnerSettingsFields, SentenceStrip, Transport } from './DictationStage'
import { phaseText, readRunnerSettings, useDictationRunner, type RunnerSettings } from './dictationRunner'
import './listeningDictation.css'

export function PublicListeningDictationPage({ code }: { code: string }) {
  const [data, setData] = useState<DictationPlay | null>(null)
  const [problem, setProblem] = useState<'missing' | 'error' | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [audio, setAudio] = useState<HTMLAudioElement | null>(null)
  const [settings, setSettings] = useState<RunnerSettings>(readRunnerSettings)
  const items = data?.items ?? []
  const { runner, state } = useDictationRunner(audio, items)

  useEffect(() => {
    const controller = new AbortController()
    readPublicDictation(code.trim().toUpperCase(), controller.signal).then(result => {
      if (!controller.signal.aborted) setData(result)
    }).catch(error => {
      if (controller.signal.aborted) return
      setProblem(error instanceof DictationError && error.status === 404 ? 'missing' : 'error')
    })
    return () => controller.abort()
  }, [code, attempt])

  const current = items[state.index]
  const changeSettings = (next: RunnerSettings) => {
    setSettings(next)
    runner?.setSettings(next)
  }

  return (
    <div className="listening-dictation-page" data-surface-mode="student">
      <header className="listening-dictation-header">
        <a href="/" aria-label="返回獭石首页">獭石</a>
        <span>听句填词</span>
      </header>
      <main {...pageColumnProps('standard', 'listening-dictation-shell')}>
        {problem ? (
          problem === 'missing'
            ? <EmptyState otter="not-found">没有找到这份听写单。再扫一次纸上的二维码，或者问问老师。</EmptyState>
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
                  {state.phase === 'idle' ? '点一个句号只听那一句，或者从头连着听' : phaseText(state, settings, current)}
                  {state.phase === 'writing' && <strong className="listening-dictation-countdown">{state.remaining}</strong>}
                </p>
              </div>
              <SentenceStrip items={items} state={state} label="句号，点一下听这一句" onPick={index => runner?.playOne(index)} />
              {runner && <Transport runner={runner} state={state} items={items} startLabel="从头连着听" />}
            </section>
            <section {...surfaceProps({ variant: 'board', padding: 'md' }, 'listening-dictation-options')} aria-label="播放设置">
              <RunnerSettingsFields settings={settings} onChange={changeSettings} />
            </section>
          </>
        )}
      </main>
    </div>
  )
}
