// Generated file — do not edit. Run `pnpm -C app icons:generate` instead.
import { EqbIcon, EqbIconFace, type EqbIconProps } from '../EqbIcon'

export function Target({ variant, ...props }: EqbIconProps) {
  const line = <><circle cx="12" cy="12" r="9.25" /><path d="M2.75 12H4.85 M19.15 12H21.25 M12 2.75V4.85 M12 19.15V21.25" /><path d="M10.08 12H13.92 M12 10.08V13.92" /></>
  return (
    <EqbIcon {...props}>
      {variant === undefined ? line : <>
        <EqbIconFace shown={variant === 'line'}>{line}</EqbIconFace>
        <EqbIconFace shown={variant === 'fill'}><path fill="currentColor" fillRule="evenodd" strokeWidth="1.25" d="M21.115 13.575A9.25 9.25 0 0 1 13.575 21.115L13.575 19.15A1.575 1.575 0 0 0 10.425 19.15L10.425 21.115A9.25 9.25 0 0 1 2.885 13.575L4.85 13.575A1.575 1.575 0 0 0 4.85 10.425L2.885 10.425A9.25 9.25 0 0 1 10.425 2.885L10.425 4.85A1.575 1.575 0 0 0 13.575 4.85L13.575 2.885A9.25 9.25 0 0 1 21.115 10.425L19.15 10.425A1.575 1.575 0 0 0 19.15 13.575L21.115 13.575ZM10.425 10.08A1.575 1.575 0 0 1 13.575 10.08V10.425H13.92A1.575 1.575 0 0 1 13.92 13.575H13.575V13.92A1.575 1.575 0 0 1 10.425 13.92V13.575H10.08A1.575 1.575 0 0 1 10.08 10.425H10.425Z" /></EqbIconFace>
      </>}
    </EqbIcon>
  )
}
