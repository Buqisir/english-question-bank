// Generated file — do not edit. Run `pnpm -C app icons:generate` instead.
import { EqbIcon, EqbIconFace, type EqbIconProps } from '../EqbIcon'

export function Notebook({ variant, ...props }: EqbIconProps) {
  const line = <><rect x="5.3" y="3.3" width="15.6" height="17.4" rx="3.9" /><path d="M3.25 8.94 H7.15 M3.25 15.06 H7.15" /><path d="M11.05 8.94 H17 M11.05 13.02 H15.1" /></>
  return (
    <EqbIcon {...props}>
      {variant === undefined ? line : <>
        <EqbIconFace shown={variant === 'line'}>{line}</EqbIconFace>
        <EqbIconFace shown={variant === 'fill'}><path fill="currentColor" fillRule="evenodd" strokeWidth="1.25" d="M9.2 3.3H17A3.9 3.9 0 0 1 20.9 7.2V16.8A3.9 3.9 0 0 1 17 20.7H9.2A3.9 3.9 0 0 1 5.3 16.8V7.2A3.9 3.9 0 0 1 9.2 3.3ZM11.05 10.515A1.575 1.575 0 0 1 11.05 7.365L17 7.365A1.575 1.575 0 0 1 17 10.515ZM11.05 14.595A1.575 1.575 0 0 1 11.05 11.445L15.1 11.445A1.575 1.575 0 0 1 15.1 14.595ZM5.625 8.94a1.625 1.625 0 1 0 3.25 0a1.625 1.625 0 1 0 -3.25 0ZM5.625 15.06a1.625 1.625 0 1 0 3.25 0a1.625 1.625 0 1 0 -3.25 0Z" /><path strokeWidth="2.25" d="M3.25 8.94H4.5M3.25 15.06H4.5" /></EqbIconFace>
      </>}
    </EqbIcon>
  )
}
