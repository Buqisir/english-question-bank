// Generated file — do not edit. Run `pnpm -C app icons:generate` instead.
import { EqbIcon, EqbIconFace, type EqbIconProps } from '../EqbIcon'

export function NoteCard({ variant, ...props }: EqbIconProps) {
  const line = <><path d="M7.4 3.25H16.6Q20.75 3.25 20.75 7.4V13.4C20.75 17.6 17.6 20.75 13.4 20.75H7.4Q3.25 20.75 3.25 16.6V7.4Q3.25 3.25 7.4 3.25Z" /><path d="M20.75 13.4H16.5Q13.4 13.4 13.4 16.5V20.75" /></>
  return (
    <EqbIcon {...props}>
      {variant === undefined ? line : <>
        <EqbIconFace shown={variant === 'line'}>{line}</EqbIconFace>
        <EqbIconFace shown={variant === 'fill'}><path fill="currentColor" strokeWidth="1.5" d="M7.5 3.75H16.5A3.75 3.75 0 0 1 20.25 7.5V11.125H16A4.875 4.875 0 0 0 11.125 16V20.25H7.5A3.75 3.75 0 0 1 3.75 16.5V7.5A3.75 3.75 0 0 1 7.5 3.75Z" /><path fill="currentColor" strokeWidth="1.5" d="M16 14.875H20.2A5.35 5.35 0 0 1 14.875 20.2V16A1.125 1.125 0 0 1 16 14.875Z" /></EqbIconFace>
      </>}
    </EqbIcon>
  )
}
