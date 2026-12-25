import { useEffect, useState, useSyncExternalStore } from 'react'
import { trackAudioIconState } from '../../hooks/useAudioIconState.ts'
import type { AudioIconState } from '../../icons/MotionIcons'
import type { StudyCard } from '../../services/wordReview.ts'

/** 选的口音没有录音就用另一个。 */
export const audioOf = (card: StudyCard, accent: 'uk' | 'us') => card.audio?.[accent] ?? card.audio?.uk ?? card.audio?.us ?? null
export const ipaOf = (card: StudyCard, accent: 'uk' | 'us') => card.ipa[accent] ?? card.ipa.uk ?? card.ipa.us

/** 一段空录音（安全策略不许 audio 用 data: 地址，做成 blob）：在「开始背」那一下点击里先放一次，iPhone 才许后面自己念。 */
function silence() {
  const bytes = Uint8Array.from(atob('UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA='), letter => letter.charCodeAt(0))
  return URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }))
}

/** 背词的发音：整轮只用一个 audio。录音先取好放在内存里，断网也能念。 */
function createWordPlayer() {
  const audio = new Audio()
  const clips = new Map<string, string>()
  const listeners = new Set<() => void>()
  let state: AudioIconState = 'idle'
  let turn = 0
  const set = (next: AudioIconState) => {
    if (next === state) return
    state = next
    for (const notify of listeners) notify()
  }
  trackAudioIconState(audio, set)
  return {
    getState: () => state,
    subscribe(notify: () => void) {
      listeners.add(notify)
      return () => { listeners.delete(notify) }
    },
    unlock() {
      const url = silence()
      audio.src = url
      void audio.play().catch(() => {}).finally(() => URL.revokeObjectURL(url))
    },
    prepare(urls: readonly string[]) {
      for (const url of new Set(urls)) {
        if (clips.has(url)) continue
        fetch(url).then(response => response.ok ? response.blob() : null).then(blob => {
          if (blob && !clips.has(url)) clips.set(url, URL.createObjectURL(blob))
        }).catch(() => {})
      }
    },
    play(url: string) {
      const mine = turn += 1
      audio.src = clips.get(url) ?? url
      set('waiting')
      audio.play().catch(() => { if (turn === mine) set('idle') })
    },
    stop() { turn += 1; audio.pause() },
    dispose() {
      audio.pause()
      for (const clip of clips.values()) URL.revokeObjectURL(clip)
      clips.clear()
    },
  }
}

export function useWordPlayer() {
  const [player] = useState(createWordPlayer)
  useEffect(() => () => player.dispose(), [player])
  return player
}
export type WordPlayer = ReturnType<typeof createWordPlayer>
export const useSoundState = (player: WordPlayer) => useSyncExternalStore(player.subscribe, player.getState)
