/** 「同话题·人与自我-生活与学习-社区服务」在窄卡上只看得到前半截，看不到真正相同的那一层。
 * 卡上只留每条话题的最后一层（「同话题·社区服务」），完整的路径由调用处放进 title。 */
export function compactTopicReasonLabel(label: string): string {
  const prefix = '同话题·'
  if (!label.startsWith(prefix)) return label
  const leaves = label
    .slice(prefix.length)
    .split('/')
    .map((topic) => topic.split('-').pop()?.trim() || topic.trim())
    .filter(Boolean)
  return leaves.length ? `${prefix}${leaves.join('/')}` : label
}
