// Generated file — do not edit. Run `pnpm -C app icons:generate` instead.
import { EqbIcon, EqbIconFace, type EqbIconProps } from '../EqbIcon'

export function BookOpen({ variant, ...props }: EqbIconProps) {
  const line = <><path d="M12 5.664 C10.205 4.476 7.776 4.08 3.024 4.08 V17.808 C7.776 17.808 10.205 18.204 12 19.392 C13.795 18.204 16.224 17.808 20.976 17.808 V4.08 C16.224 4.08 13.795 4.476 12 5.664 Z" /><path d="M12 5.664 V19.392" /></>
  return (
    <EqbIcon {...props}>
      {variant === undefined ? line : <>
        <EqbIconFace shown={variant === 'line'}>{line}</EqbIconFace>
        <EqbIconFace shown={variant === 'fill'}><path fill="currentColor" fillRule="evenodd" strokeWidth="1.25" d="M3.024 4.08C6.529 4.08 8.77 4.295 10.425 4.885V15A1.575 1.575 0 0 0 13.575 15V4.885C15.23 4.295 17.471 4.08 20.976 4.08V17.808C16.224 17.808 13.795 18.204 12 19.392C10.205 18.204 7.776 17.808 3.024 17.808Z" /></EqbIconFace>
      </>}
    </EqbIcon>
  )
}
