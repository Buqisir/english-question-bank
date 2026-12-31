// Generated file — do not edit. Run `pnpm -C app icons:generate` instead.
import { EqbIcon, EqbIconFace, type EqbIconProps } from '../EqbIcon'

export function InfoCircle({ variant, ...props }: EqbIconProps) {
  const line = <><circle cx="12" cy="12" r="9.25" /><circle cx="12" cy="7.4" r="1.1" fill="currentColor" stroke="none" /><path d="M12 12V16.3" /></>
  return (
    <EqbIcon {...props}>
      {variant === undefined ? line : <>
        <EqbIconFace shown={variant === 'line'}>{line}</EqbIconFace>
        <EqbIconFace shown={variant === 'fill'}><path fill="currentColor" fillRule="evenodd" strokeWidth="1.25" d="M2.75 12A9.25 9.25 0 1 1 21.25 12A9.25 9.25 0 1 1 2.75 12ZM10.025 7.4a1.975 1.975 0 1 0 3.95 0a1.975 1.975 0 1 0 -3.95 0ZM10.325 12A1.675 1.675 0 0 1 13.675 12L13.675 16.3A1.675 1.675 0 0 1 10.325 16.3Z" /></EqbIconFace>
      </>}
    </EqbIcon>
  )
}
