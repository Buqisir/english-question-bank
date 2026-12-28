// Generated file — do not edit. Run `pnpm -C app icons:generate` instead.
import { EqbIcon, EqbIconFace, type EqbIconProps } from '../EqbIcon'

export function Target({ variant, ...props }: EqbIconProps) {
  const line = <><circle cx="12" cy="12" r="9.25" /><path d="M2.75 12H4.85 M19.15 12H21.25 M12 2.75V4.85 M12 19.15V21.25" /><path d="M10.08 12H13.92 M12 10.08V13.92" /></>
  return (
    <EqbIcon {...props}>
      {variant === undefined ? line : <>
        <EqbIconFace shown={variant === 'line'}>{line}</EqbIconFace>
        <EqbIconFace shown={variant === 'fill'}><circle cx="12" cy="12" r="9" strokeWidth="2.75" /><circle cx="12" cy="12" r="3.1" fill="currentColor" stroke="none" /><path strokeWidth="2.25" d="M2.75 12H4.85 M19.15 12H21.25 M12 2.75V4.85 M12 19.15V21.25" /></EqbIconFace>
      </>}
    </EqbIcon>
  )
}
