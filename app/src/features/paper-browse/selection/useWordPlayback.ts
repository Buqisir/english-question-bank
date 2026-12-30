import { useSyncExternalStore } from 'react'
import { getDictionaryAudioSnapshot, playDictionaryAudio, prepareDictionaryAudio, subscribeDictionaryAudio } from './dictionaryAudio'

/** 一条读音按钮要的播放参数。和查词卡共用一个播放位，一次只响一个；放不出时图标回到原样。 */
export function useWordPlayback() {
  const audio = useSyncExternalStore(subscribeDictionaryAudio, getDictionaryAudioSnapshot)
  return (url: string, label: string) => ({
    label,
    state: audio.key === url ? audio.state : 'idle' as const,
    prepare: () => prepareDictionaryAudio(url),
    play: () => { void playDictionaryAudio(url).catch(() => {}) },
  })
}
