// Generated file — do not edit. Run `pnpm -C app icons:generate` instead.
import { EqbIcon, EqbIconFace, type EqbIconProps } from '../EqbIcon'

export function PauseCircle({ variant, ...props }: EqbIconProps) {
  const line = <><circle cx="12" cy="12" r="9.25" /><path d="M9.338 8.273 v7.455 M14.662 8.273 v7.455" /></>
  return (
    <EqbIcon {...props}>
      {variant === undefined ? line : <>
        <EqbIconFace shown={variant === 'line'}>{line}</EqbIconFace>
        <EqbIconFace shown={variant === 'fill'}><path fill="currentColor" fillRule="evenodd" strokeWidth="1.25" d="M2.75 12A9.25 9.25 0 1 1 21.25 12A9.25 9.25 0 1 1 2.75 12ZM7.625 8.6A1.675 1.675 0 0 1 10.975 8.6L10.975 15.4A1.675 1.675 0 0 1 7.625 15.4ZM13.025 8.6A1.675 1.675 0 0 1 16.375 8.6L16.375 15.4A1.675 1.675 0 0 1 13.025 15.4Z" /></EqbIconFace>
      </>}
    </EqbIcon>
  )
}
