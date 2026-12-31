// Generated file — do not edit. Run `pnpm -C app icons:generate` instead.
import { EqbIcon, EqbIconFace, type EqbIconProps } from '../EqbIcon'

export function Eye({ variant, ...props }: EqbIconProps) {
  const line = <><path d="M2.38 12 C2.38 10.62 2.789 10.155 3.606 9.226 C5.239 7.37 7.977 5.266 12 5.266 C16.023 5.266 18.761 7.37 20.394 9.226 C21.211 10.155 21.62 10.62 21.62 12 C21.62 13.212 21.211 13.62 20.394 14.438 C18.638 16.314 16.473 17.916 12 17.916 C7.527 17.916 5.362 16.314 3.606 14.438 C2.789 13.62 2.38 13.212 2.38 12 Z" /><circle cx="12" cy="12" r="2.645" fill="currentColor" stroke="none" /></>
  return (
    <EqbIcon {...props}>
      {variant === undefined ? line : <>
        <EqbIconFace shown={variant === 'line'}>{line}</EqbIconFace>
        <EqbIconFace shown={variant === 'fill'}><path fill="currentColor" fillRule="evenodd" strokeWidth="1.25" d="M2.38 12 C2.38 10.62 2.789 10.155 3.606 9.226 C5.239 7.37 7.977 5.266 12 5.266 C16.023 5.266 18.761 7.37 20.394 9.226 C21.211 10.155 21.62 10.62 21.62 12 C21.62 13.212 21.211 13.62 20.394 14.438 C18.638 16.314 16.473 17.916 12 17.916 C7.527 17.916 5.362 16.314 3.606 14.438 C2.789 13.62 2.38 13.212 2.38 12 ZM8.275 11.8a3.725 3.725 0 1 0 7.45 0a3.725 3.725 0 1 0 -7.45 0Z" /></EqbIconFace>
      </>}
    </EqbIcon>
  )
}
