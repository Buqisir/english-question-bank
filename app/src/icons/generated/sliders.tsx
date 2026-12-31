// Generated file — do not edit. Run `pnpm -C app icons:generate` instead.
import { EqbIcon, EqbIconFace, type EqbIconProps } from '../EqbIcon'

export function Sliders({ variant, ...props }: EqbIconProps) {
  const line = <><path d="M2.5 7H9.6M18.4 7H21.5M2.5 17H5.6M14.4 17H21.5" /><path d="M11.35 3.8H16.65A1.85 1.85 0 0 1 18.5 5.65V8.35A1.85 1.85 0 0 1 16.65 10.2H11.35A1.85 1.85 0 0 1 9.5 8.35V5.65A1.85 1.85 0 0 1 11.35 3.8ZM12.2 5.4A0.8 0.8 0 0 0 11.4 6.2V7.9A0.8 0.8 0 0 0 12.2 8.7H15.8A0.8 0.8 0 0 0 16.6 7.9V6.2A0.8 0.8 0 0 0 15.8 5.4Z" fill="currentColor" stroke="none" /><path d="M7.35 13.8H12.65A1.85 1.85 0 0 1 14.5 15.65V18.35A1.85 1.85 0 0 1 12.65 20.2H7.35A1.85 1.85 0 0 1 5.5 18.35V15.65A1.85 1.85 0 0 1 7.35 13.8ZM8.2 15.4A0.8 0.8 0 0 0 7.4 16.2V17.9A0.8 0.8 0 0 0 8.2 18.7H11.8A0.8 0.8 0 0 0 12.6 17.9V16.2A0.8 0.8 0 0 0 11.8 15.4Z" fill="currentColor" stroke="none" /></>
  return (
    <EqbIcon {...props}>
      {variant === undefined ? line : <>
        <EqbIconFace shown={variant === 'line'}>{line}</EqbIconFace>
        <EqbIconFace shown={variant === 'fill'}><path strokeWidth="2.25" d="M2.5 7H21.5M2.5 17H21.5" /><rect fill="currentColor" x="10.125" y="4.325" width="7.75" height="5.35" rx="1.375" strokeWidth="1.25" /><rect fill="currentColor" x="6.125" y="14.325" width="7.75" height="5.35" rx="1.375" strokeWidth="1.25" /></EqbIconFace>
      </>}
    </EqbIcon>
  )
}
