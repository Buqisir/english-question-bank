// Generated file — do not edit. Run `pnpm -C app icons:generate` instead.
import { EqbIcon, EqbIconFace, type EqbIconProps } from '../EqbIcon'

export function Headphones({ variant, ...props }: EqbIconProps) {
  const line = <><path d="M3.25 15.6 V12.4 C3.25 6.95 7.2 3.6 12 3.6 S20.75 6.95 20.75 12.4 V15.6" /><path d="M5.14 13.254 L6.223 13.063 A2.2 2.2 0 0 1 8.772 14.848 L9.345 18.097 A2.2 2.2 0 0 1 7.56 20.646 L6.477 20.837 A2.2 2.2 0 0 1 3.928 19.052 L3.355 15.803 A2.2 2.2 0 0 1 5.14 13.254 Z" /><path d="M18.86 13.254 L17.777 13.063 A2.2 2.2 0 0 0 15.228 14.848 L14.655 18.097 A2.2 2.2 0 0 0 16.44 20.646 L17.523 20.837 A2.2 2.2 0 0 0 20.072 19.052 L20.645 15.803 A2.2 2.2 0 0 0 18.86 13.254 Z" /></>
  return (
    <EqbIcon {...props}>
      {variant === undefined ? line : <>
        <EqbIconFace shown={variant === 'line'}>{line}</EqbIconFace>
        <EqbIconFace shown={variant === 'fill'}><path strokeWidth="2.25" d="M3.25 15.6 V12.4 C3.25 6.95 7.2 3.6 12 3.6 S20.75 6.95 20.75 12.4 V15.6" /><path fill="currentColor" strokeWidth="2.25" d="M5.14 13.254 L6.223 13.063 A2.2 2.2 0 0 1 8.772 14.848 L9.345 18.097 A2.2 2.2 0 0 1 7.56 20.646 L6.477 20.837 A2.2 2.2 0 0 1 3.928 19.052 L3.355 15.803 A2.2 2.2 0 0 1 5.14 13.254 Z" /><path fill="currentColor" strokeWidth="2.25" d="M18.86 13.254 L17.777 13.063 A2.2 2.2 0 0 0 15.228 14.848 L14.655 18.097 A2.2 2.2 0 0 0 16.44 20.646 L17.523 20.837 A2.2 2.2 0 0 0 20.072 19.052 L20.645 15.803 A2.2 2.2 0 0 0 18.86 13.254 Z" /></EqbIconFace>
      </>}
    </EqbIcon>
  )
}
