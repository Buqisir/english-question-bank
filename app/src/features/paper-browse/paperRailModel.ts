// 整卷页目录的内容和名字，以及剪刀线安排。只算，不带界面和状态。
import {
  projectCanonicalWritingChrome,
  selectedFamilyContractIdForGroup,
} from '../../../../shared/paper-canonical/consumerProjection.mjs'
import { canonicalModeForGroup, type WholePaperConsumption } from '../paper-intelligence/canonicalConsumptionClient.ts'
import { findWritingBlockRange } from '../paper-intelligence/writingPageModel.mjs'
import type { PaperAssetV1 } from '../../domain/paperAsset.ts'
import type { QuestionGroupCard } from '../../domain/questionBank'
import { groupDisplayName, groupSlot, groupSlotName } from '../../domain/groupDisplayName'
import type { GroupModel } from './paperSheetModels.ts'

export function canonicalWritingNavigationChrome({
  consumption,
  groupId,
  renderedGroupIds,
}: {
  consumption: WholePaperConsumption
  groupId: string
  renderedGroupIds: ReadonlyArray<string>
}): ReturnType<typeof projectCanonicalWritingChrome> | null {
  const familyContractId = selectedFamilyContractIdForGroup({
    consumption,
    groupId,
  })
  if (
    familyContractId !== 'application-writing'
    && familyContractId !== 'continuation-writing'
  ) return null
  if (
    canonicalModeForGroup(
      consumption,
      familyContractId,
      groupId,
    ) !== 'canonical'
  ) return null
  return projectCanonicalWritingChrome({
    consumption,
    groupId,
    renderedGroupIds,
  })
}

function railGroupLabel(title: string): string {
  const trimmed = title.trim()
  const readingLetter = trimmed.match(/^Reading\s+([A-D])$/i)
  if (readingLetter) return readingLetter[1].toUpperCase()
  return trimmed.replace(/\s*[（(]\s*满分\s*[\d.]+\s*分\s*[）)]\s*$/, '')
}

// 左栏、讲评标题、浮条用全称，和首页、草稿卷同一套叫法（shared/groupDisplayName.mjs；
// Owner 2026-12-02：「统一好全部中文」，听力叫「听力第一节／第二节」，左栏也用全称）。
// 这里自成一体、不调外部函数：校验脚本会把它单独取出来跑。
export function canonicalRailLabel(
  consumption: WholePaperConsumption | null,
  groupId: string,
): string | null {
  const node = consumption?.visibleStructure?.find(
    (entry) => entry.kind === 'group' && entry.groupId === groupId,
  )
  if (node?.kind !== 'group') return null
  const labels: Record<string, string> = {
    'listening.short-dialogue': '听力第一节',
    'listening.long-form': '听力第二节',
    'reading.a': '阅读 A',
    'reading.b': '阅读 B',
    'reading.c': '阅读 C',
    'reading.d': '阅读 D',
    'reading.seven-choices': '七选五',
    'language.cloze': '完形填空',
    'language.grammar-fill': '语法填空',
    'writing.short-error-correction': '短文改错',
    'writing.application': consumption?.profileRef?.profileId === 'national-legacy'
      ? '书面表达'
      : '应用文写作',
    'writing.continuation': '读后续写',
  }
  return labels[node.slotId] ?? null
}

// 左栏、浮条用全称，和首页、草稿卷同一套（shared/groupDisplayName.mjs，Owner 2026-12-02）。
// 老卷没有题位代号时，从标题和题库卡片上认。
// 左栏只有 88 像素宽，五个字的全称放不下（Owner 2026-12-02：「左栏不想加宽……还是不要全称」）。
// 只有左栏用简称，部分名小标题已经说明是哪一部分；悬停和读屏仍给全称。
const RAIL_SHORT_LABELS: Record<string, string> = {
  听力第一节: '第一节',
  听力第二节: '第二节',
  完形填空: '完形',
  语法填空: '语法',
  应用文写作: '应用文',
}

export function railShortLabel(fullTitle: string): string {
  const readingLetter = /^阅读 ([A-D])$/.exec(fullTitle)?.[1]
  if (readingLetter) return `${readingLetter}篇`
  return RAIL_SHORT_LABELS[fullTitle] ?? fullTitle
}

export function railFullLabel(title: string, card?: QuestionGroupCard): string {
  const input = card
    ? { groupType: card.groupType, title: card.title || title, passageTitle: card.passageTitle, section: card.section }
    : { title }
  const slot = groupSlot(input)
  if (slot) return groupSlotName(slot)
  const labeled = railGroupLabel(title)
  if (/^[A-D]$/.test(labeled)) return `阅读 ${labeled}`
  if (card && card.groupType !== 'other' && card.groupType !== 'reading') return groupDisplayName(card)
  return labeled
}

// Block indices already consumed by a writing group's own pageModel (part/
// section heading, prompt instruction, 注意 instruction, answerBox — the
// full run WritingPaperPage renders around the passage) — the top-level
// loop below must not render them a second time. The group's own block
// index is excluded from the skip set: that one still renders via
// renderGroupCard (the card that mounts WritingPaperPage in the first
// place).
export function paperWritingSkipIndices(asset: PaperAssetV1 | null, groupModels: Readonly<Record<string, GroupModel>>) {
  const skip = new Set<number>()
  if (!asset) return skip
  for (const block of asset.content.blocks) {
    if (block.type !== 'group') continue
    if (groupModels[block.groupId]?.kind !== 'writing') continue
    const group = asset.content.groups[block.groupId]
    if (!group) continue
    const range = findWritingBlockRange(asset, group)
    if (!range) continue
    for (let i = range.startIdx; i <= range.endIdx; i += 1) {
      if (i !== range.groupIdx) skip.add(i)
    }
  }
  return skip
}

// one-sheet-paper: 剪刀线判定——虚线=题组可搬走内容的起点，见
// docs/cuts/one-sheet-paper/plan.md「剪刀线语义」。判定规则纯粹按「节下
// 有几个题组」（不 hardcode groupType，天然覆盖阅读的 4-题组节 vs 其余
// 单题组节）：
//   - 节下多个题组（阅读第一节）：每个题组卡自己前面一条线——每张卡本来
//     就精确等于该题组的剪走范围（字母+文章+题目，节标题/节指导语都是
//     节层的独立 sibling，不在卡内），不需要合并任何东西。
//   - 节下仅一个题组：线在节标题之后、指导语之前——若该题组紧邻的上一个
//     block 恰好是 instruction，把这条 instruction 并入题组卡（同一个
//     hover/剪走单元，「指导语跟题走」），题组卡自身的顶层 index 位置就
//     不再单独渲染（改在 instruction 的 index 位置一次性连着渲染）；没有
//     紧邻 instruction 的单题组节（目前没有这种数据，留通用兜底）则直接
//     在题组卡自己位置前插线。
//   - writing 题组（应用文/续写）整段排除在外：它们的节标题/指导语已经
//     被 findWritingBlockRange 圈进 WritingPaperPage 自己的 pageModel
//     （forbidden，paper-intelligence/**，不可改），线/hover 范围改用纯
//     CSS 兄弟选择器在 paperBrowsePage.css 里对 .pi-writing-section 之后
//     的内容画（见该文件注释）。
export function paperScissorPlan(asset: PaperAssetV1 | null) {
  const scissorGroupIndices = new Set<number>()
  const mergedGroupByInstructionIndex = new Map<number, { groupId: string; instructionText: string }>()
  const skipIndices = new Set<number>()
  // dashed-line-unify (owner 拍板 2026-07-10，原型入档 prototype.html):
  // 不变量「静息线集合 == 选中线集合」——节末题组（下一块不是可剪题组
  // 单元）的选中罩下缘在静息时必须有对应淡线，否则选中线凭空出现。
  const bottomLineGroupIndices = new Set<number>()
  // 卷末（owner 2026-09-15）：最后一个剪走单元之后再没有卷面内容，纸的
  // 下边就是它的底界——不画静息底线，选中罩也不画下缘（见 CSS
  // `--paper-end`），不变量两边同时少一条，仍然相等。
  const paperEndGroupIndices = new Set<number>()
  if (!asset) {
    return { scissorGroupIndices, mergedGroupByInstructionIndex, skipIndices, bottomLineGroupIndices, paperEndGroupIndices }
  }
  const blocks = asset.content.blocks

  const sectionGroupCounts = new Map<string, number>()
  let sectionId: string | null = null
  for (const block of blocks) {
    if (block.type === 'sectionHeading') {
      sectionId = block.sectionId
      if (!sectionGroupCounts.has(sectionId)) sectionGroupCounts.set(sectionId, 0)
    } else if (block.type === 'group' && sectionId) {
      sectionGroupCounts.set(sectionId, (sectionGroupCounts.get(sectionId) ?? 0) + 1)
    }
  }

  sectionId = null
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i]
    if (block.type === 'sectionHeading') {
      sectionId = block.sectionId
      continue
    }
    if (block.type !== 'group') continue
    const group = asset.content.groups[block.groupId]
    if (!group || group.groupType === 'writing') continue
    const count = sectionId ? sectionGroupCounts.get(sectionId) ?? 0 : 0
    if (count > 1) {
      scissorGroupIndices.add(i)
      continue
    }
    if (count === 1) {
      const prev = blocks[i - 1]
      if (prev && prev.type === 'instruction') {
        mergedGroupByInstructionIndex.set(i - 1, { groupId: block.groupId, instructionText: prev.text })
        skipIndices.add(i)
      } else {
        scissorGroupIndices.add(i)
      }
    }
  }

  // 节末判定：题组的下一块若是「instruction」（并入下一组的卡，顶线在）
  // 或「非写作 group」（其顶线即本组底界），底界有静息线可循；其余
  // （标题/分页/卷末/写作——写作的静息顶线在其内部提示起始线，不在卡的
  // 上边界）算节末，补底线。QA round 2（owner 拍板方案A 2026-07-10，
  // 原型 prototype-writing-cut.html）：写作卡的选中罩上缘随之下移到
  // 提示起始线（见 paperBrowsePage.css），标题上方的底线不再有歧义——
  // 就是上一组的底界；35cd609 的写作例外撤销。写作组自身同为剪走单元，
  // 底界一并记账（下一块按 findWritingBlockRange 圈完的 range 之后算，
  // 卡内尾随的 instruction/answerBox 不是别人的顶线）。
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i]
    if (block.type !== 'group') continue
    const group = asset.content.groups[block.groupId]
    const isWriting = group?.groupType === 'writing'
    const isCutUnit = scissorGroupIndices.has(i) || skipIndices.has(i) || isWriting
    if (!isCutUnit) continue
    let afterIdx = i + 1
    if (isWriting && group) {
      const range = findWritingBlockRange(asset, group)
      if (range) afterIdx = range.endIdx + 1
    }
    const next = blocks[afterIdx]
    const isPaperEnd = !blocks
      .slice(afterIdx)
      .some((b) => b.type === 'group' || b.type === 'sectionHeading' || b.type === 'instruction')
    if (isPaperEnd) {
      paperEndGroupIndices.add(i)
      continue
    }
    const nextHasRestingTopLine =
      next != null &&
      (next.type === 'instruction' ||
        (next.type === 'group' && asset.content.groups[next.groupId]?.groupType !== 'writing'))
    if (!nextHasRestingTopLine) bottomLineGroupIndices.add(i)
  }
  return { scissorGroupIndices, mergedGroupByInstructionIndex, skipIndices, bottomLineGroupIndices, paperEndGroupIndices }
}

// rail-panel（owner 拍板 2026-07-15，原型 B「分段面板」胜出——四变体实拍
// 对比后选定）：目录 rail 两级化，节层并入部分。sectionHeading 不再进
// rail（「第二节 (共5小题；每小题2.5分，满分12.5分)」整串换行是原版的
// 病根），部分行只留洗出来的部分名 + 右侧「满分N分」小字；题组行 = 题组
// 名 + 题号胶囊章。卷面里的节标题块照渲染不受影响——只是导航不再逐节。
export function paperRailParts(
  asset: PaperAssetV1 | null,
  consumptionForGroup: (groupId: string) => WholePaperConsumption | null,
  writingSkipIndices: ReadonlySet<number>,
) {
  if (!asset) return []
  type RailGroup = { anchor: string; title: string; range: string }
  const parts: Array<{ anchor: string; name: string; score: string | null; groups: RailGroup[] }> = []
  const renderedGroupIds = asset.content.blocks.flatMap((block) =>
    block.type === 'group' ? [block.groupId] : [],
  )
  let canonicalWritingPart:
    | { anchor: string; name: string; score: string | null; groups: RailGroup[] }
    | null = null
  // 部分标题原文形如「第三部分 语言运用(共两节，满分30分)」：括号段只留
  // 满分数字，前缀「第X部分」剥掉——分值/序数是卷面措辞，不是导航信息。
  const stripParens = (s: string) => s.replace(/[（(][^（()）]*[）)]/g, '').trim()
  const partNameOf = (text: string) => {
    const m = stripParens(text).match(/^第[一二三四五六七八九十百]+部分\s*(.*)$/)
    return m && m[1] ? m[1] : stripParens(text)
  }
  const scoreOf = (text: string) => {
    const m = text.match(/满分\s*([\d.]+)\s*分/)
    return m ? `满分${m[1]}分` : null
  }
  for (const [index, block] of asset.content.blocks.entries()) {
    if (writingSkipIndices.has(index)) continue
    if (block.type === 'partHeading') {
      canonicalWritingPart = null
      parts.push({
        anchor: block.partId,
        name: partNameOf(block.text),
        score: scoreOf(block.text),
        groups: [],
      })
    } else if (block.type === 'group') {
      const group = asset.content.groups[block.groupId]
      if (!group) continue
      const chrome = consumptionForGroup(block.groupId)
        ? canonicalWritingNavigationChrome({
            consumption: consumptionForGroup(block.groupId)!,
            groupId: block.groupId,
            renderedGroupIds,
          })
        : null
      if (chrome) {
        if (chrome.part) {
          canonicalWritingPart = {
            anchor: chrome.part.partId,
            name: partNameOf(chrome.part.text),
            score: scoreOf(chrome.part.text),
            groups: [],
          }
          parts.push(canonicalWritingPart)
        }
        if (!chrome.section) continue
        if (!canonicalWritingPart) {
          canonicalWritingPart = {
            anchor: chrome.section.sectionId,
            name: '',
            score: null,
            groups: [],
          }
          parts.push(canonicalWritingPart)
        }
        canonicalWritingPart.groups.push({
          anchor: block.groupId,
          title: chrome.section.text,
          range: '',
        })
        continue
      }
      canonicalWritingPart = consumptionForGroup(block.groupId) && selectedFamilyContractIdForGroup({
        consumption: consumptionForGroup(block.groupId)!, groupId: block.groupId,
      }) === 'error-correction' ? parts.at(-1) ?? null : null
      const questionNos = group.questionIds
        .map((qid) => asset.content.questions[qid]?.questionNo)
        .filter((no): no is number => typeof no === 'number')
        .sort((a, b) => a - b)
      const range = questionNos.length
        ? questionNos.length === 1
          ? `${questionNos[0]}`
          : `${questionNos[0]}-${questionNos[questionNos.length - 1]}`
        : ''
      let part = parts[parts.length - 1]
      if (!part) {
        // 数据以题组开头（无部分标题）的防御桶：无名部分，不渲染头行
        part = { anchor: block.groupId, name: '', score: null, groups: [] }
        parts.push(part)
      }
      part.groups.push({ anchor: block.groupId, title: group.title, range })
    }
    // sectionHeading: 不进 rail（见上方拍板注释）
  }
  return parts
}

export type PaperRailParts = ReturnType<typeof paperRailParts>

export function paperRailGroupAnchors(railParts: ReturnType<typeof paperRailParts>) {
  const anchors = new Set<string>()
  for (const part of railParts) {
    for (const group of part.groups) anchors.add(group.anchor)
  }
  return anchors
}

/**
 * 滚动停在的锚点归哪一组（左栏高亮、跟随卡片、獭獭牌子都用它）。大标题和说明也是锚点（reading、language.cloze……），
 * 停在它们上面时算后面紧跟的那一组；卷尾后面没有组了，算前面最近的一组。认不出的返回 null。
 */
export function railGroupAtAnchor(asset: PaperAssetV1, railGroupAnchors: ReadonlySet<string>, anchor: string): string | null {
  if (railGroupAnchors.has(anchor)) return anchor
  const blocks = asset.content.blocks as ReadonlyArray<{ type: string; groupId?: string; partId?: string; sectionId?: string; instructionId?: string }>
  const at = blocks.findIndex((block) => [block.groupId, block.instructionId, block.sectionId, block.partId].includes(anchor))
  if (at < 0) return null
  const inRail = (block: { type: string; groupId?: string }) => block.type === 'group' && block.groupId !== undefined && railGroupAnchors.has(block.groupId)
  return (blocks.slice(at).find(inRail) ?? blocks.slice(0, at).findLast(inRail))?.groupId ?? null
}
