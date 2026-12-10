import type { RefObject } from 'react'
import { useTextWordLookup } from './useTextWordLookup'

/** 组件写法：给只能传渲染函数的地方用（如逐句录音稿的 renderLookup={host => <TextWordLookup hostRef={host} />}）。 */
export function TextWordLookup({ hostRef, enabled }: { hostRef: RefObject<HTMLElement | null>; enabled?: boolean }) {
  return useTextWordLookup({ hostRef, enabled })
}
