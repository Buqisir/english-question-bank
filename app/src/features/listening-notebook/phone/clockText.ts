/** 录音多长，写成 0:31。和播放条一样舍去零头，两处的数对得上。 */
export function clockText(seconds: number) {
  const whole = Math.floor(seconds)
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}
