import { useCallback, useEffect, useRef, useState } from 'react'
import { Pencil } from '../../../icons'
import { PlaybackIcon } from '../../../icons/MotionIcons'
import { Button } from '../../../shared-ui/Button'
import { ChipToggle } from '../../../shared-ui/Chip'
import type { ListeningSentence } from '../../../domain/listeningAnalysis'
import { playClip } from '../playClip'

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
  const stop = useRef<() => void>(() => {})
  const looping = useRef(false)
  const rate = useRef(1)
  useEffect(() => { looping.current = loop }, [loop])
  useEffect(() => () => { looping.current = false; stop.current() }, [])

  const play = useCallback(function run() {
    if (!audio) return
    stop.current()
    activate(audio)
    setPlaying(true)
    let manual = false
    const end = playClip(audio, sentence.passes[0], rate.current, () => {
      if (!manual) setHeard(value => value + 1)
      if (looping.current && !manual) { setTimeout(() => { if (looping.current) run() }, 500); return }
      setPlaying(false)
      stop.current = () => {}
    })
    stop.current = () => { manual = true; end() }
  }, [activate, audio, sentence])

  return <section className="evidence-card" aria-label="答案在这句">
    <h4>答案在这句{heard > 0 && <span className="notebook-muted">听了 {heard} 遍</span>}</h4>
    <p className="notebook-paper" lang="en">{sentence.speaker && <b>{sentence.speaker}: </b>}{sentence.en}</p>
    {sentence.zh && <p className="evidence-card-zh">{sentence.zh}</p>}
    <div className="evidence-card-keys">
      <Button size="pill" tone="solid" disabled={!audio} label={playing ? '停' : '听这句'} icon={<PlaybackIcon playing={playing} size={20} variant="fill" />}
        onClick={() => { if (playing) { looping.current = false; setLoop(false); stop.current() } else play() }} />
      <ChipToggle pressed={slow} onClick={() => {
        rate.current = slow ? 1 : 0.75
        setSlow(!slow)
        // 正在放就地变速，不停下重来：停下时浏览器的 pause 事件来得晚，会把新的一遍误当成放完了。
        if (playing && audio) audio.playbackRate = rate.current
      }}>慢速</ChipToggle>
      <ChipToggle pressed={loop} onClick={() => { looping.current = !loop; setLoop(!loop); if (!loop && !playing) play() }}>循环</ChipToggle>
      <Button size="lg" tone="strong" icon={<Pencil size={16} />} onClick={() => { looping.current = false; stop.current(); onDictate() }}>听写</Button>
    </div>
  </section>
}
