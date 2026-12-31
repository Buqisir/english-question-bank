/* 顶栏返回键回到来处（Owner 2026-12-10 定「顶栏合并」遗留 a）。
 *
 * 站内每次 pushState 时，在新这一条历史记录的 state 里记一笔「从哪来」（eqbBack）。返回键看到它就 history.back()，
 * 回到原来那一条（滚动位置、列表状态都跟着回来），键上写「返回<来处>」；看不到就不是站内推进来的
 * （直接打开链接、新标签、分享进来），绝不 history.back()，免得退出站外，改走层级上一级。
 * 参照 Mastodon ColumnBackButton（#24835「返回键跑出站外」：有站内路由记录才 goBack，否则回首页），
 * 以及更早 glitch-soc 改用 history.state 而不是 history.length（刷新、恢复标签后 length 不准）。 */

export type BackOrigin = { label: string }

/* 键上最多写到「返回个人空间」这么长（规划线程验收 12-10）：来处名字超过 4 个字就只写「返回」。 */
const MAX_ORIGIN_CHARS = 4

const VIEW_NAMES: Record<string, string> = {
  browse: '找题',
  detail: '题组',
  'paper-browse': '整卷',
  'draft-paper': '草稿卷',
  'my-space': '个人空间',
  'vocabulary-notebook': '生词本',
  'vocabulary-review': '过生词',
  'word-review': '复习',
  'vocabulary-dictation-workbench': '听写',
  'vocabulary-practice': '生词组',
  'listening-notebook': '听力题本',
  word: '獭獭词典',
  'word-frequency': '真题词频',
  'paper-vocabulary': '本卷词汇',
  mistakes: '我的错题',
  'ops-review': '试卷审核',
  admin: '找题',
}

/** 这一页叫什么，给下一页的返回键用。 */
export function originName(search: string): string {
  const params = new URLSearchParams(search)
  const view = params.get('view')
  if (view === null) return '找题'
  if (view === 'my-space' && params.get('spaceSection') === 'listening-notebooks') return '听力题本'
  return VIEW_NAMES[view] ?? ''
}

/** 推一条新历史记录时放进 state 的一笔：从 `fromSearch` 这一页来。 */
export function backOriginState(fromSearch: string): { eqbBack: BackOrigin } {
  return { eqbBack: { label: originName(fromSearch) } }
}

/** 当前这条历史记录是不是站内推进来的；是就给出来处。 */
export function readBackOrigin(state: unknown = typeof window === 'undefined' ? null : window.history.state): BackOrigin | null {
  const origin = (state as { eqbBack?: unknown } | null)?.eqbBack
  if (!origin || typeof origin !== 'object') return null
  const label = (origin as { label?: unknown }).label
  return { label: typeof label === 'string' ? label : '' }
}

export function backLabel(name: string): string {
  return name && [...name].length <= MAX_ORIGIN_CHARS ? `返回${name}` : '返回'
}
