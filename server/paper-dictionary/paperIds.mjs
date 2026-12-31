// 从卷号看出真题还是模拟、哪一年。
export function paperSourceOf(paperId) {
  return paperId.startsWith('paper-gaokao-') ? 'real' : 'mock'
}

export function paperYearOf(paperId) {
  const year = /-(20\d\d)(?=-|$)/.exec(paperId)?.[1]
  return year ? Number(year) : null
}
