/**
 * 单元页「听力里怎么读」：点一句，从这一句句首开始放、句末停（单元包规格）。
 * 链接只带卷、段、句三个编号（paper、seg、sent），点的时候才去取这一段的录音和句子时间
 * （/api/listening-recommendations/material，和题本、错题同一个接口，一次读一卷），再交给录音播放模块：
 * 省流量音轨、WebKit 句首提前量、断网都在那里。整页只有一个 <audio>。
 */
import { sentenceClipUrl } from '../../../../shared/paper-dictionary/audioUrl.mjs'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ListeningSentence } from '../../domain/listeningAnalysis'
import { readMaterialEntries } from '../listening-notebook/api'
import { clipPlayer, type ClipResult } from '../paper-browse/clipPlayer'
import type { ListeningAudioSource } from '../paper-browse/listeningAudioSource'
import type { PackListeningItem } from './api'

type Loaded = { audio: ListeningAudioSource; sentences: ListeningSentence[] }
export type SentencePlayerState = { key: string | null; phase: 'idle' | 'loading' | 'playing' | 'error' }

/** 单句录音前后各多带不到 0.1 秒，放到头为止，别按句长掐掉尾音。 */
const CLIP_TAIL_SECONDS = 1

export const listeningItemKey = (item: PackListeningItem) => `${item.link.paper}|${item.link.sent}`

export function useSentencePlayer() {
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const cache = useRef(new Map<string, Promise<Loaded | null>>())
  /** 每点一次一个号：又点了别的句子后，上一次的结果不算数。 */
  const turn = useRef(0)
  const [state, setState] = useState<SentencePlayerState>({ key: null, phase: 'idle' })

  useEffect(() => {
    const audio = audioRef.current
    return () => {
      // 还在取材料的那一次不算数了：离开页面后别出声。
      turn.current += 1
      if (audio) clipPlayer(audio).dispose()
    }
  }, [])

  const load = useCallback((paper: string, seg: string) => {
    const key = `${paper}|${seg}`
    let pending = cache.current.get(key)
    if (!pending) {
      pending = readMaterialEntries(paper, seg).then(entries => {
        const entry = entries.find(item => item.audio?.segmentId === seg && item.material?.sentences?.length)
        return entry?.audio && entry.material?.sentences ? { audio: entry.audio, sentences: entry.material.sentences } : null
      })
      pending.catch(() => cache.current.delete(key))
      cache.current.set(key, pending)
    }
    return pending
  }, [])

  const toggle = useCallback(async (item: PackListeningItem) => {
    const audio = audioRef.current
    if (!audio) return
    const clip = clipPlayer(audio)
    const key = listeningItemKey(item)
    if (state.key === key && state.phase === 'playing') {
      clip.pause()
      return
    }
    const mine = ++turn.current
    clip.pause()
    setState({ key, phase: 'loading' })
    try {
      const loaded = await load(item.link.paper, item.link.seg)
      if (mine !== turn.current) return
      const sentence = loaded?.sentences.find(entry => entry.id === item.link.sent)
      if (!loaded || !sentence) throw new Error('sentence not found')
      // 只放一句：从媒体键恢复时没有句末，不让它往下放。
      clip.onOutsidePlay = () => audio.pause()
      const pass = sentence.passes[0]
      // 每一句多半在不同的卷里，只要这一句的字节（BUB-669）；拿不到再跳着放整份录音。
      const clipUrl = sentenceClipUrl(loaded.audio.url, pass.start, pass.end)
      setState({ key, phase: 'playing' })
      let result: ClipResult = 'failed'
      if (clipUrl) {
        clip.setSource({ url: clipUrl })
        result = await clip.play({ start: 0, end: pass.end - pass.start + CLIP_TAIL_SECONDS })
      }
      if (result === 'failed' && mine === turn.current) {
        clip.setSource(loaded.audio)
        result = await clip.play(pass)
      }
      if (mine === turn.current) setState({ key, phase: result === 'failed' ? 'error' : 'idle' })
    } catch {
      if (mine === turn.current) setState({ key, phase: 'error' })
    }
  }, [load, state])

  return { audioRef, state, toggle }
}
