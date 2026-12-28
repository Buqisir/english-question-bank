// 样稿用的荧光笔图标，取自句子分析卡线程的演示原型（BUB-723）。
const NIB = 'M12.3 2.7L9.11 5.89Q8.4 6.6 8.4 7.6L8.4 8.1Q8.4 9.2 7.62 9.98L3.59 14.01Q3.1 14.5 3.78 14.66L9.52 16.04Q10.2 16.2 10.69 15.71L12.02 14.38Q12.8 13.6 13.9 13.6L14.4 13.6Q15.4 13.6 16.11 12.89L19.3 9.7'
export function MarkIcon({ on }: { on: boolean }) {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {on ? <><path fill="currentColor" strokeWidth="1.25" d={`${NIB}Z`} /><path stroke="#fff" strokeWidth="1.9" strokeLinecap="butt" d="M8.2 6.4L15.6 13.8" /></> : <><path d={NIB} /><path d="M8.75 6.95L15.05 13.25" /></>}
    <path d="M3 21H21" /></svg>
}
