import { useEffect, useRef, useState } from 'react'
import { Pencil } from '../../../icons'
import { PlaybackIcon } from '../../../icons/MotionIcons'
import { Button } from '../../../shared-ui/Button'
import { ChipToggle } from '../../../shared-ui/Chip'
import type { ListeningSentence } from '../../../domain/listeningAnalysis'
import { Notice } from '../../../shared-ui/Notice'
import { playSentence, setSentenceRate, SLOW_RATE } from '../playSentence'

const LOOP_GAP_MS = 500

/**
 * 答案在这句：把证据原句摆出来，就地反复听。只放这一句，听完自己停；开了「循环」就一直放，
 * 「慢速」0.75 倍。不用拉开整段原文去找。
 */
export function EvidenceCard({ sentence, audio, activate, onDictate }: {
  sentence: ListeningSentence
  audio: HTMLAudioElement | null
  activate: (audio: HTMLAudioElement) => void
  onDictate: () => void
}) {
  const [playing, setPlaying] = useState(false)
  const [slow, setSlow] = useState(false)
  const [loop, setLoop] = useState(false)
  const [heard, setHeard] = useState(0)
  const [failed, setFailed] = useState(false)
  const stop = useRef<() => void>(() => {})
  const looping = useRef(false)
  const rate = useRef(1)
  useEffect(() => () => { looping.current = false; stop.current() }, [])

  const play = () => {
    if (!audio) return
    stop.current()
    activate(audio)
    setFailed(false)
    setPlaying(true)
    let gap: ReturnType<typeof setTimeout> | undefined
    let halt = () => {}
    const run = () => {
      halt = playSentence(audio, sentence.passes[0], rate.current, result => {
        if (result === 'ended') setHeard(value => value + 1)
        if (result === 'ended' && looping.current) { gap = setTimeout(run, LOOP_GAP_MS); return }
        // 断网、被来电打断都停下来等人再按，不自己反复试。
        looping.current = false
        setLoop(false)
        setPlaying(false)
        setFailed(result === 'failed')
      })
    }
    stop.current = () => { clearTimeout(gap); halt(); setPlaying(false) }
    run()
  }
  const stopAll = () => { looping.current = false; setLoop(false); stop.current() }

  return <section className="evidence-card" aria-label="答案在这句">
    <h4>答案在这句{heard > 0 && <span className="notebook-muted">听了 {heard} 遍</span>}</h4>
    <p className="notebook-paper" lang="en">{sentence.speaker && <b>{sentence.speaker}: </b>}{sentence.en}</p>
    <div className="evidence-card-keys">
      <Button size="pill" tone="solid" disabled={!audio} label={playing ? '停' : '听这句'} icon={<PlaybackIcon playing={playing} size={20} variant="fill" />}
        onClick={() => { if (playing) stopAll(); else play() }} />
      <ChipToggle pressed={slow} onClick={() => {
        rate.current = slow ? 1 : SLOW_RATE
        setSlow(!slow)
        // 正在放就地变速，不停下重来：停下时浏览器的 pause 事件来得晚，会把新的一遍误当成放完了。
        if (playing && audio) setSentenceRate(audio, rate.current)
      }}>慢速</ChipToggle>
      <ChipToggle pressed={loop} onClick={() => { looping.current = !loop; setLoop(!loop); if (!loop && !playing) play() }}>循环</ChipToggle>
      <Button size="lg" tone="strong" icon={<Pencil size={16} />} onClick={() => { stopAll(); onDictate() }}>听写</Button>
    </div>
    {failed && <Notice kind="error">这句没放出来，检查网络后再按一次。</Notice>}
    {/* 键在译文前面：一进讲评就按得到，也先听再看译文。 */}
    {sentence.zh && <p className="evidence-card-zh">{sentence.zh}</p>}
  </section>
}
