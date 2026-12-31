// Generated file — do not edit. Run `pnpm -C app icons:generate` instead.
import { EqbIcon, EqbIconFace, type EqbIconProps } from '../EqbIcon'

export function RefreshCw({ variant, ...props }: EqbIconProps) {
  const line = <><path d="M3.728 8.986 A8.8 8.8 0 0 1 19.623 7.6" /><path d="M15.0928 8.39376 L19.623 7.6 L20.4168 3.06976" /><path d="M20.272 15.014 A8.8 8.8 0 0 1 4.377 16.4" /><path d="M8.90724 15.6062 L4.377 16.4 L3.58324 20.9302" /></>
  return (
    <EqbIcon {...props}>
      {variant === undefined ? line : <>
        <EqbIconFace shown={variant === 'line'}>{line}</EqbIconFace>
        <EqbIconFace shown={variant === 'fill'}><path strokeWidth="3.1" d="M3.728 8.986 A8.8 8.8 0 0 1 19.623 7.6" /><path strokeWidth="3.1" d="M15.0928 8.39376 L19.623 7.6 L20.4168 3.06976" /><path strokeWidth="3.1" d="M20.272 15.014 A8.8 8.8 0 0 1 4.377 16.4" /><path strokeWidth="3.1" d="M8.90724 15.6062 L4.377 16.4 L3.58324 20.9302" /></EqbIconFace>
      </>}
    </EqbIcon>
  )
}
