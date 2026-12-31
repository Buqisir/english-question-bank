// Generated file — do not edit. Run `pnpm -C app icons:generate` instead.
import { EqbIcon, EqbIconFace, type EqbIconProps } from '../EqbIcon'

export function Palette({ variant, ...props }: EqbIconProps) {
  const line = <><path d="M10.628 4.262 C15.038 2.371 20.288 3.947 21.338 7.517 C22.388 10.877 20.078 14.027 16.613 14.027 C15.038 14.027 14.46 15.024 14.828 16.337 C15.342 18.174 13.778 20.642 11.573 20.537 C6.218 20.326 2.018 16.757 2.438 12.032 C2.753 8.776 6.008 6.152 10.628 4.262 Z" /><circle cx="6.953" cy="12.242" r="1.7" fill="currentColor" stroke="none" /><circle cx="10.838" cy="9.091" r="1.7" fill="currentColor" stroke="none" /><circle cx="16.088" cy="8.567" r="1.7" fill="currentColor" stroke="none" /></>
  return (
    <EqbIcon {...props}>
      {variant === undefined ? line : <>
        <EqbIconFace shown={variant === 'line'}>{line}</EqbIconFace>
        <EqbIconFace shown={variant === 'fill'}><path fill="currentColor" fillRule="evenodd" strokeWidth="1.25" d="M10.628 4.262 C15.038 2.371 20.288 3.947 21.338 7.517 C22.388 10.877 20.078 14.027 16.613 14.027 C15.038 14.027 14.46 15.024 14.828 16.337 C15.342 18.174 13.778 20.642 11.573 20.537 C6.218 20.326 2.018 16.757 2.438 12.032 C2.753 8.776 6.008 6.152 10.628 4.262 ZM4.628 12.242a2.325 2.325 0 1 0 4.65 0a2.325 2.325 0 1 0 -4.65 0ZM8.513 9.091a2.325 2.325 0 1 0 4.65 0a2.325 2.325 0 1 0 -4.65 0ZM13.763 8.567a2.325 2.325 0 1 0 4.65 0a2.325 2.325 0 1 0 -4.65 0Z" /></EqbIconFace>
      </>}
    </EqbIcon>
  )
}
