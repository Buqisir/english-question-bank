// 讲评态下的显式点选——右边只显示这次点击对应的解析。questionId 为空是
// 写作组整框点选。null 选择表示右边还没有解析，不跟随滚动。
export type LectureSelection = {
  groupId: string
  questionId: string | null
  evidenceId: string | null
  optionLabel: string | null
}
