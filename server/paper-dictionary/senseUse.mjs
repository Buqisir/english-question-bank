// 词条页和快卡的义项按已判次数分组、排先后、收起（BUB-552），不看词条文件里写死的 origin、folded。
// 分组和先后按全库已判的卷算，谁打开都一样；counts 是当前读者看得到的次数，和「在卷子里」列表同一口径。

const sum = ({ gaokao, mock }) => gaokao + mock
const NONE = { gaokaoPapers: 0, gaokao: 0, mockPapers: 0, mock: 0 }
const GROUPS = ['gaokao', 'mock', 'dictionary']

/**
 * uses：{ 义项 id: { gaokaoPapers, gaokao, mockPapers, mock } }（全库）；own：{ 义项 id: { gaokao, mock } }（当前读者）。
 * 一个义项都没判过时返回 null，照词条文件的写法显示。
 * 先比出现在几份卷里，再比次数：一篇文章反复用一个词，不该把冷门义顶到最前。
 */
export function sensesByUse(senses, uses, own = {}) {
  const useOf = sense => uses?.[sense.senseId] ?? NONE
  if (!senses.some(sense => sum(useOf(sense)) > 0)) return null
  const keyOf = sense => {
    const use = useOf(sense)
    const group = use.gaokao ? 0 : use.mock ? 1 : 2
    return [group, -use.gaokaoPapers, -use.gaokao, -use.mockPapers, -use.mock]
  }
  return senses.map(sense => ({ sense, key: keyOf(sense) }))
    .sort((a, b) => a.key.map((value, at) => value - b.key[at]).find(Boolean) ?? 0)
    .map(({ sense, key: [group] }) => ({ ...sense, origin: GROUPS[group], folded: group === 2,
      counts: { gaokao: own[sense.senseId]?.gaokao ?? 0, mock: own[sense.senseId]?.mock ?? 0 } }))
}
