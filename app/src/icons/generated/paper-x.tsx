// Generated file — do not edit. Run `pnpm -C app icons:generate` instead.
import { EqbIcon, EqbIconFace, type EqbIconProps } from '../EqbIcon'

export function PaperX({ variant, ...props }: EqbIconProps) {
  const line = <><path d="M7.383 3.009 H16.617 Q19.776 3.009 19.776 6.168 V14.819 C19.776 18.415 16.957 20.991 13.458 20.991 H7.383 Q4.224 20.991 4.224 17.832 V6.168 Q4.224 3.009 7.383 3.009 Z" /><path d="M19.776 14.819 H16.52 Q13.458 14.819 13.458 17.881 V20.991" /><path d="M9.699 6.8 L13.7 10.801 M13.7 6.8 L9.699 10.801" /></>
  return (
    <EqbIcon {...props}>
      {variant === undefined ? line : <>
        <EqbIconFace shown={variant === 'line'}>{line}</EqbIconFace>
        <EqbIconFace shown={variant === 'fill'}><path fill="currentColor" fillRule="evenodd" strokeWidth="1.25" d="M7.383 3.009H16.617Q19.776 3.009 19.776 6.168V12.875H16.6A5.125 5.125 0 0 0 11.475 18V20.991H7.383Q4.224 20.991 4.224 17.832V6.168Q4.224 3.009 7.383 3.009ZM11.691 6.573L12.577 5.686A1.575 1.575 0 0 1 14.805 7.914L13.918 8.8L14.805 9.686A1.575 1.575 0 0 1 12.577 11.914L11.691 11.027L10.805 11.914A1.575 1.575 0 0 1 8.577 9.686L9.464 8.8L8.577 7.914A1.575 1.575 0 0 1 10.805 5.686Z" /><path fill="currentColor" fillRule="evenodd" strokeWidth="1.25" d="M16.6 16.125H19.7C19.4 18.8 17.6 20.6 14.725 20.95V18A1.875 1.875 0 0 1 16.6 16.125Z" /></EqbIconFace>
      </>}
    </EqbIcon>
  )
}
