// Generated file — do not edit. Run `pnpm -C app icons:generate` instead.
import { EqbIcon, EqbIconFace, type EqbIconProps } from '../EqbIcon'

export function Armchair({ variant, ...props }: EqbIconProps) {
  const line = <><path d="M6.4 9.2 V6.6 Q6.4 3.2 9.8 3.2 H14.2 Q17.6 3.2 17.6 6.6 V9.2" /><path d="M7.6 14.2 V11.6 A2.4 2.4 0 0 0 2.8 11.6 V15.4 Q2.8 18 5.4 18 H18.6 Q21.2 18 21.2 15.4 V11.6 A2.4 2.4 0 0 0 16.4 11.6 V14.2 Z" /><path d="M6.2 18 V20.8" /><path d="M17.8 18 V20.8" /></>
  return (
    <EqbIcon {...props}>
      {variant === undefined ? line : <>
        <EqbIconFace shown={variant === 'line'}>{line}</EqbIconFace>
        <EqbIconFace shown={variant === 'fill'}><path fill="currentColor" fillRule="evenodd" strokeWidth="1.25" d="M5.975 15.825V10.7875A1.5875 1.5875 0 0 0 2.8 10.7875V15.4Q2.8 18 5.4 18H18.6Q21.2 18 21.2 15.4V10.7875A1.5875 1.5875 0 0 0 18.025 10.7875V15.825Z" /><path fill="currentColor" fillRule="evenodd" strokeWidth="1.25" d="M6.4 6.835V6.6Q6.4 3.2 9.8 3.2H14.2Q17.6 3.2 17.6 6.6V6.835A4.4375 4.4375 0 0 0 15.175 10.79V12.575H8.825V10.79A4.4375 4.4375 0 0 0 6.4 6.835Z" /><path strokeWidth="2.25" d="M6.2 18.6V20.6M17.8 18.6V20.6" /></EqbIconFace>
      </>}
    </EqbIcon>
  )
}
