// 獭獭词典出现索引的 viewer（docs/cuts/otter-index/contract.md 第 2 节）：从路由 context 算出
// { staff, answers }。staff 和软发布可见性同一个判断（createPublicationReader：Owner 本人、人类账号、非 Agent）。
// answers 一律 false：词典接口目前不输出任何答案派生数据（选项对错、答案词形行），要开放时另走答案隔离审查。
export function otterViewerFromRequest(context) {
  const session = context?.session
  const staff = session?.role === 'owner' && session.accountKind === 'human' && !context.agent
  return Object.freeze({ staff: Boolean(staff), answers: false })
}
