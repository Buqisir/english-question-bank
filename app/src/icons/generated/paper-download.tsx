// Generated file — do not edit. Run `pnpm -C app icons:generate` instead.
import { EqbIcon, EqbIconFace, type EqbIconProps } from '../EqbIcon'

export function PaperDownload({ variant, ...props }: EqbIconProps) {
  const line = <><path d="M7.383 3.009 H16.617 Q19.776 3.009 19.776 6.168 V14.819 C19.776 18.415 16.957 20.991 13.458 20.991 H7.383 Q4.224 20.991 4.224 17.832 V6.168 Q4.224 3.009 7.383 3.009 Z" /><path d="M19.776 14.819 H16.52 Q13.458 14.819 13.458 17.881 V20.991" /><path d="M12 7.14 V12.243 M9.084 9.327 L12 12.243 L14.916 9.327" /></>
  return (
    <EqbIcon {...props}>
      {variant === undefined ? line : <>
        <EqbIconFace shown={variant === 'line'}>{line}</EqbIconFace>
        <EqbIconFace shown={variant === 'fill'}><path fill="currentColor" fillRule="evenodd" strokeWidth="1.25" d="M7.383 3.009H16.617Q19.776 3.009 19.776 6.168V12.875H16.6A5.125 5.125 0 0 0 11.475 18V20.991H7.383Q4.224 20.991 4.224 17.832V6.168Q4.224 3.009 7.383 3.009ZM10.4 6.7A1.6 1.6 0 0 1 13.6 6.7V8.2H14.9A1.25 1.25 0 0 1 15.78 10.33L12.99 13.1A1.4 1.4 0 0 1 11.01 13.1L8.22 10.33A1.25 1.25 0 0 1 9.1 8.2H10.4Z" /><path fill="currentColor" fillRule="evenodd" strokeWidth="1.25" d="M16.6 16.125H19.7C19.4 18.8 17.6 20.6 14.725 20.95V18A1.875 1.875 0 0 1 16.6 16.125Z" /></EqbIconFace>
      </>}
    </EqbIcon>
  )
}
