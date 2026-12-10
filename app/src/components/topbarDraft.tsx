import { EqbIcon, type EqbIconProps } from '../icons/EqbIcon'
import type { ReactNode } from 'react'

const raw: Record<string, string> = {"B1": "<path d=\"M8.4 7 H15.6 Q19 7 19 10.4 V17.35 Q19 20.75 15.6 20.75 H8.4 Q5 20.75 5 17.35 V10.4 Q5 7 8.4 7 Z\"/><path d=\"M9 7 V5 Q9 2.5 11.5 2.5 H12.5 Q15 2.5 15 5 V7\"/><path d=\"M8.5 20.75 V15.75 Q8.5 13.75 10.5 13.75 H13.5 Q15.5 13.75 15.5 15.75 V20.75\"/>", "B2": "<path d=\"M4 10.9 L10.55 4.75 Q12 3.4 13.45 4.75 L20 10.9 V17.75 Q20 20.75 17 20.75 H7 Q4 20.75 4 17.75 Z\"/><path d=\"M9.6 20.75 V16.75 Q9.6 14.5 12 14.5 Q14.4 14.5 14.4 16.75 V20.75\"/>", "B3": "<path d=\"M7.75 3.5 H16.25 Q20.5 3.5 20.5 7.75 V16.25 Q20.5 20.5 16.25 20.5 H7.75 Q3.5 20.5 3.5 16.25 V7.75 Q3.5 3.5 7.75 3.5 Z\"/><circle cx=\"12\" cy=\"9.6\" r=\"2.35\"/><path d=\"M7.25 20.5 Q8 15.75 12 15.75 Q16 15.75 16.75 20.5\"/>", "C1": "<path d=\"M7.5 2.75 H16.75 Q19.5 2.75 19.5 5.5 V6.25 A1.75 1.75 0 0 0 19.5 9.75 V11.25 A1.75 1.75 0 0 0 19.5 14.75 V18.5 Q19.5 21.25 16.75 21.25 H7.5 Q4.5 21.25 4.5 18.25 V5.75 Q4.5 2.75 7.5 2.75 Z\"/><path d=\"M9 2.75 V21.25\"/>", "C2": "<path d=\"M7.5 2.75 H14.5 Q17.25 2.75 17.25 5.5 V6 H18.75 Q20.75 6 20.75 8 V9.25 Q20.75 11.25 18.75 11.25 H17.25 V18.5 Q17.25 21.25 14.5 21.25 H7.5 Q4.5 21.25 4.5 18.25 V5.75 Q4.5 2.75 7.5 2.75 Z\"/><path d=\"M9 2.75 V21.25\"/>", "B4": "<path d=\"M5 11 Q5 4.25 12 4.25 Q19 4.25 19 11 V18 Q19 21 16 21 H8 Q5 21 5 18 Z\"/><path d=\"M8.5 21 V16.5 Q8.5 14.5 10.5 14.5 H13.5 Q15.5 14.5 15.5 16.5 V21\"/><path d=\"M10.75 2.5 H13.25\"/>", "C3": "<path d=\"M7.5 2.75 H16.75 Q19.5 2.75 19.5 5.5 V6 A2.25 2.25 0 0 0 19.5 10.5 V13.5 A2.25 2.25 0 0 0 19.5 18 V18.5 Q19.5 21.25 16.75 21.25 H7.5 Q4.5 21.25 4.5 18.25 V5.75 Q4.5 2.75 7.5 2.75 Z\"/><path d=\"M9 2.75 V21.25\"/>", "B5": "<path d=\"M5 11 Q5 4.25 12 4.25 Q19 4.25 19 11 V18 Q19 21 16 21 H8 Q5 21 5 18 Z\"/><path d=\"M7.75 21 V17.75 Q7.75 16 9.5 16 H14.5 Q16.25 16 16.25 17.75 V21\"/><path d=\"M10.75 2.5 H13.25\"/>", "B6": "<path d=\"M5 11 Q5 4.25 12 4.25 Q19 4.25 19 11 V18 Q19 21 16 21 H8 Q5 21 5 18 Z\"/><path d=\"M5 13.5 H19\"/><path d=\"M10.75 2.5 H13.25\"/>"}

export function draftConfig(): { b?: string; c?: string; d?: string; back?: string } {
  try { return JSON.parse(localStorage.getItem('eqb-draft') || '{}') } catch { return {} }
}
export function DraftIcon({ id, variant = 'line', ...props }: EqbIconProps & { id: string }): ReactNode {
  const markup = raw[id]
  const first = markup.match(/^<(path|circle)[^>]*\/>/)?.[0] ?? ''
  return (
    <EqbIcon {...props}>
      {variant === 'fill' && <g fill="currentColor" fillOpacity={0.16} stroke="none" dangerouslySetInnerHTML={{ __html: first }} />}
      <g dangerouslySetInnerHTML={{ __html: markup }} />
    </EqbIcon>
  )
}
