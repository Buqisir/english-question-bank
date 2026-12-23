// 上一版有、这一版没有、又没有正当去处的超纲词条（BUB-596：改取词范围时误删过 56 条，别的检查都没拦住）。
export const lostEntries = (before, after, excused) => Object.keys(before)
  .filter(id => !Object.hasOwn(after, id)).map(id => id.slice(2)).filter(word => !excused(word)).sort()
