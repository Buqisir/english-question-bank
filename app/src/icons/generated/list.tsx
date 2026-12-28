// Generated file — do not edit. Run `pnpm -C app icons:generate` instead.
import { EqbIcon, EqbIconFace, type EqbIconProps } from '../EqbIcon'

export function List({ variant, ...props }: EqbIconProps) {
  const line = <><circle cx="4" cy="6.5" r="1.2" fill="currentColor" stroke="none" /><circle cx="4" cy="12" r="1.2" fill="currentColor" stroke="none" /><circle cx="4" cy="17.5" r="1.2" fill="currentColor" stroke="none" /><path d="M9 6.5H20M9 12H20M9 17.5H15.5" /></>
  return (
    <EqbIcon {...props}>
      {variant === undefined ? line : <>
        <EqbIconFace shown={variant === 'line'}>{line}</EqbIconFace>
        <EqbIconFace shown={variant === 'fill'}><circle cx="4" cy="6.2" r="1.9" fill="currentColor" stroke="none" /><circle cx="4" cy="12" r="1.9" fill="currentColor" stroke="none" /><circle cx="4" cy="17.8" r="1.9" fill="currentColor" stroke="none" /><path strokeWidth="3.1" d="M9.6 6.2H20M9.6 12H20M9.6 17.8H15.4" /></EqbIconFace>
      </>}
    </EqbIcon>
  )
}
