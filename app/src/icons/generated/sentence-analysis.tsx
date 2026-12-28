// Generated file — do not edit. Run `pnpm -C app icons:generate` instead.
import { EqbIcon, EqbIconFace, type EqbIconProps } from '../EqbIcon'

export function SentenceAnalysis({ variant, ...props }: EqbIconProps) {
  const line = <><path d="M12.3 2.7L9.11 5.89Q8.4 6.6 8.4 7.6L8.4 8.1Q8.4 9.2 7.62 9.98L3.59 14.01Q3.1 14.5 3.78 14.66L9.52 16.04Q10.2 16.2 10.69 15.71L12.02 14.38Q12.8 13.6 13.9 13.6L14.4 13.6Q15.4 13.6 16.11 12.89L19.3 9.7" /><path d="M8.75 6.95L15.05 13.25" /><path d="M3 21H21" /></>
  return (
    <EqbIcon {...props}>
      {variant === undefined ? line : <>
        <EqbIconFace shown={variant === 'line'}>{line}</EqbIconFace>
        <EqbIconFace shown={variant === 'fill'}><path fill="currentColor" fillRule="evenodd" strokeWidth="1.25" d="M12.3 2.7L9.549 5.451L16.549 12.451L19.3 9.7Z" /><path fill="currentColor" fillRule="evenodd" strokeWidth="1.25" d="M8.311 8.808Q8.136 9.464 7.62 9.98L3.59 14.01Q3.1 14.5 3.78 14.66L9.52 16.04Q10.2 16.2 10.69 15.71L12.02 14.38Q12.536 13.864 13.192 13.69Z" /><path strokeWidth="2.25" d="M3 21H21" /></EqbIconFace>
      </>}
    </EqbIcon>
  )
}
