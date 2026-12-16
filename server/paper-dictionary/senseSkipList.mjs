import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

// 判义线程的虚词名单（Owner 12-16 03:13 PT：真题里的虚词不逐处判义，只判实词）。名单只有一份，在判义脚本旁边；
// 这里只读它，不另抄。词典写入线程按它维护每卷的「实词待判」数（paper_index.pending_content_count）。
export const SENSE_SKIP_LIST_FILE = path.join('scripts', 'paper-dictionary', 'sense-judge', 'agent-skip-entries.json')

// 返回 { digest, version, ids }；文件不在返回 { missing: true }，读坏返回 { error }。两种情况调用方都让实词待判数
// 保持 null（规划 12-16：不当空名单算，否则实词待判会等于总数）。digest 跟着版本号和名单内容走。
export function readSenseSkipList(rootDir) {
  const file = path.join(rootDir, SENSE_SKIP_LIST_FILE)
  if (!existsSync(file)) return { missing: true }
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof data?.version !== 'string' || !data.version || !Array.isArray(data.groups)) throw new Error('缺 version 或 groups')
    const ids = [...new Set(data.groups.flatMap(group => {
      if (!Array.isArray(group?.entryIds)) throw new Error('groups[].entryIds 不是数组')
      return group.entryIds
    }))]
    if (!ids.length || ids.some(id => typeof id !== 'string' || !id)) throw new Error('entryIds 为空或含非字符串')
    ids.sort()
    const digest = `${data.version}:${createHash('sha256').update(JSON.stringify(ids)).digest('hex').slice(0, 16)}`
    return { digest, version: data.version, ids }
  } catch (error) {
    return { error: error.message }
  }
}
