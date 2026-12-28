// Generated file — do not edit. Run `pnpm -C app icons:generate` instead.
import { EqbIcon, EqbIconFace, type EqbIconProps } from '../EqbIcon'

export function Presentation({ variant, ...props }: EqbIconProps) {
  const line = <><path d="M12.5 3.5 H18.25 Q20.75 3.5 20.75 6 V12.5 Q20.75 15 18.25 15 H17.25" /><circle cx="6.2" cy="7.05" r="2.55" /><path d="M2.85 19.9 V17.35 C2.85 14.6 4.05 13.35 6.2 13.35 C8.35 13.35 9.55 14.6 9.55 17.35 V19.9 Q9.55 20.75 8.7 20.75 H3.7 Q2.85 20.75 2.85 19.9 Z M8.68125 14.31875 C9.65 13.9 10.55 12.75 11.65 11.95 C12.45 11.35 13.35 10.85 14.35 10.65" /></>
  return (
    <EqbIcon {...props}>
      {variant === undefined ? line : <>
        <EqbIconFace shown={variant === 'line'}>{line}</EqbIconFace>
        <EqbIconFace shown={variant === 'fill'}><circle fill="currentColor" cx="6.2" cy="7.05" r="2.775" strokeWidth="1.25" /><path fill="currentColor" fillRule="evenodd" strokeWidth="1.25" d="M2.85 19.9V17.35C2.85 14.6 4.05 13.35 6.2 13.35C8.35 13.35 9.55 14.6 9.55 17.35V19.9Q9.55 20.75 8.7 20.75H3.7Q2.85 20.75 2.85 19.9Z" /><path fill="currentColor" fillRule="evenodd" strokeWidth="1.25" d="M11.9 7.974V4.7Q11.9 3.5 13.1 3.5H18.25Q20.75 3.5 20.75 6V12.5Q20.75 15 18.25 15H13.185C13.34 14.858 13.481 14.736 13.609 14.643C14.266 14.15 14.513 14.013 15.003 13.915A3.33 3.33 0 0 0 13.697 7.385C13.092 7.506 12.48 7.717 11.9 7.974Z" /><path strokeWidth="2.25" d="M8.681 14.319C9.65 13.9 10.55 12.75 11.65 11.95C12.45 11.35 13.35 10.85 14.35 10.65" /></EqbIconFace>
      </>}
    </EqbIcon>
  )
}
