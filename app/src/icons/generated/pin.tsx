// Generated file — do not edit. Run `pnpm -C app icons:generate` instead.
import { EqbIcon, EqbIconFace, type EqbIconProps } from '../EqbIcon'

export function Pin({ variant, ...props }: EqbIconProps) {
  const line = <><path d="M7 3.8 C9.8 3.05 14.2 3.05 17 3.8" /><path d="M9.2 3.52 L9.2 7.15 C9.2 8.95 8.4 9.85 7.15 11.35 L6.15 12.65 C5.55 13.4 5.8 14.7 6.85 14.7 L17.15 14.7 C18.2 14.7 18.45 13.4 17.85 12.65 L16.85 11.35 C15.6 9.85 14.8 8.95 14.8 7.15 L14.8 3.52" /><path d="M12 14.7 L12 21" /></>
  return (
    <EqbIcon {...props}>
      {variant === undefined ? line : <>
        <EqbIconFace shown={variant === 'line'}>{line}</EqbIconFace>
        <EqbIconFace shown={variant === 'fill'}><path strokeWidth="2.25" d="M7 3.8 C9.8 3.05 14.2 3.05 17 3.8" /><path fill="currentColor" fillRule="evenodd" strokeWidth="1.25" d="M9.2 3.52 L9.2 7.15 C9.2 8.95 8.4 9.85 7.15 11.35 L6.15 12.65 C5.55 13.4 5.8 14.7 6.85 14.7 L17.15 14.7 C18.2 14.7 18.45 13.4 17.85 12.65 L16.85 11.35 C15.6 9.85 14.8 8.95 14.8 7.15 L14.8 3.52Z" /><path strokeWidth="2.25" d="M12 14.7 L12 21" /></EqbIconFace>
      </>}
    </EqbIcon>
  )
}
