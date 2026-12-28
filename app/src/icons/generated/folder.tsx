// Generated file — do not edit. Run `pnpm -C app icons:generate` instead.
import { EqbIcon, EqbIconFace, type EqbIconProps } from '../EqbIcon'

export function Folder({ variant, ...props }: EqbIconProps) {
  const line = <><path d="M3.053 16.473 V6.103 Q3.053 4.07 5.087 4.07 H8.34 Q9.001 4.07 9.509 4.578 L10.272 5.341 Q10.729 5.798 11.492 5.798 H17.388 A3.558 3.558 0 0 1 20.947 9.357 V16.473 A3.558 3.558 0 0 1 17.388 20.032 H6.612 A3.558 3.558 0 0 1 3.053 16.473 Z" /></>
  return (
    <EqbIcon {...props}>
      {variant === undefined ? line : <>
        <EqbIconFace shown={variant === 'line'}>{line}</EqbIconFace>
        <EqbIconFace shown={variant === 'fill'}><path fill="currentColor" fillRule="evenodd" strokeWidth="1.25" d="M3.053 16.473 V6.103 Q3.053 4.07 5.087 4.07 H8.34 Q9.001 4.07 9.509 4.578 L10.272 5.341 Q10.729 5.798 11.492 5.798 H17.388 A3.558 3.558 0 0 1 20.947 9.357 V16.473 A3.558 3.558 0 0 1 17.388 20.032 H6.612 A3.558 3.558 0 0 1 3.053 16.473 Z" /></EqbIconFace>
      </>}
    </EqbIcon>
  )
}
