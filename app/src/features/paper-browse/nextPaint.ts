// 等浏览器画完下一帧再接着算（requestAnimationFrame 之后再排一个任务）。页面在后台时没有帧，靠定时器往下走（浏览器会把后台定时器放慢到约 1 秒一次）。
export function nextPaint(): Promise<void> {
  return new Promise((resolve) => {
    const go = () => { clearTimeout(timer); cancelAnimationFrame(frame); resolve() }
    const timer = setTimeout(go, 100)
    const frame = requestAnimationFrame(() => { setTimeout(go, 0) })
  })
}
