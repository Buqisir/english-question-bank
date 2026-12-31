/** 一行装不下就横着滑的胶囊、标签。两边的淡出见 useScrollFade.ts；窄屏怎么横滑由调用处的类名写。 */
import type { HTMLAttributes } from 'react'
import { useScrollFade } from './useScrollFade.ts'

export function ScrollRow(props: HTMLAttributes<HTMLDivElement>) {
  return <div ref={useScrollFade()} {...props} />
}
