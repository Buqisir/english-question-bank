/** 课程里的位置：有课本单元名的写单元名，别的照旧写周次和天次。 */
export function coursePlace(source: { week: number; group: number; sourceLabel?: string }): string {
  return hasOwnName(source.sourceLabel) ? source.sourceLabel : `第 ${source.week} 周 · Day ${source.group}`
}

export function groupName(source: { group: number; sourceLabel?: string }): string {
  return hasOwnName(source.sourceLabel) ? source.sourceLabel : `Day ${source.group}`
}

export function hasOwnName(label: string | undefined): label is string {
  return Boolean(label) && !/^Day\b/.test(label!)
}
