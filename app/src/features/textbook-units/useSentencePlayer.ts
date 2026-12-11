/**
 * 单元页「听力里怎么读」：点一句，从这一句句首开始放、句末停（单元包规格）。
 * 链接只带卷、段、句三个编号（paper、seg、sent），点的时候才去取这一段的录音和句子时间
 * （/api/listening-recommendations/material，和题本、错题同一个接口，一次读一卷），再交给听力 C 的
 * sentencePlayback 控制器起播：WebKit 句首提前量、句子时间口径都和题本页一样。整页只有一个 <audio>。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ListeningSentence } from '../../domain/listeningAnalysis'
import { readMaterialEntries } from '../listening-notebook/api'
import { sentencePlayback } from '../paper-browse/sentencePlayback'
import type { PackListeningItem } from './api'

type Loaded = { url: string; sentences: ListeningSentence[] }
export type SentencePlayerState = { key: string | null; phase: 'idle' | 'loading' | 'playing' | 'error' }

export const listeningItemKey = (item: PackListeningItem) => `${item.link.paper}|${item.link.sent}`

export function useSentencePlayer() {
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const cache = useRef(new Map<string, Promise<Loaded | null>>())
  const stopAt = useRef<number | null>(null)
  const [state, setState] = useState<SentencePlayerState>({ key: null, phase: 'idle' })

  useEffect(() => {
    const audio = audioRef.current
    if (!audio) return undefined
    const onTime = () => {
      if (stopAt.current !== null && audio.currentTime >= stopAt.current) {
        stopAt.current = null
        audio.pause()
      }
    }
    const onPause = () => setState(current => (current.phase === 'playing' ? { ...current, phase: 'idle' } : current))
    audio.addEventListener('timeupdate', onTime)
    audio.addEventListener('pause', onPause)
    return () => {
      audio.removeEventListener('timeupdate', onTime)
      audio.removeEventListener('pause', onPause)
      audio.pause()
    }
  }, [])

  const load = useCallback((paper: string, seg: string) => {
    const key = `${paper}|${seg}`
    let pending = cache.current.get(key)
    if (!pending) {
      pending = readMaterialEntries(paper, seg).then(entries => {
        const entry = entries.find(item => item.audio?.segmentId === seg && item.material?.sentences?.length)
        return entry?.audio && entry.material?.sentences ? { url: entry.audio.url, sentences: entry.material.sentences } : null
      })
      pending.catch(() => cache.current.delete(key))
      cache.current.set(key, pending)
    }
    return pending
  }, [])

  const toggle = useCallback(async (item: PackListeningItem) => {
    const audio = audioRef.current
    if (!audio) return
    const key = listeningItemKey(item)
    if (state.key === key && state.phase === 'playing') {
      audio.pause()
      return
    }
    stopAt.current = null
    audio.pause()
    setState({ key, phase: 'loading' })
    try {
      const loaded = await load(item.link.paper, item.link.seg)
      const index = loaded?.sentences.findIndex(sentence => sentence.id === item.link.sent) ?? -1
      if (!loaded || index < 0) throw new Error('sentence not found')
      if (audio.getAttribute('src') !== loaded.url) audio.src = loaded.url
      const controller = sentencePlayback(audio)
      controller.setSentences(loaded.sentences)
      stopAt.current = loaded.sentences[index].passes[0].end
      setState({ key, phase: 'playing' })
      await controller.play(index)
    } catch {
      stopAt.current = null
      setState({ key, phase: 'error' })
    }
  }, [load, state])

  return { audioRef, state, toggle }
}
