/**
 * 「第一次用到」提示登记表（H5，docs/cuts/ui-hint-layers/spec.md 第 2 节）。
 *
 * 全站的一次性提示都登记在这里，别处不另写。每条约 40 字以内；全站先不超过 8 条，
 * 再加要先问 Owner。同一段文字也是同处 InfoButton 的正文：提示关掉后，点 ⓘ 还能看到。
 */

export type FirstUseTipEntry = {
  /** 弹层标题（问句或名词）。 */
  title: string
  /** 正文，一两句。 */
  body: string
  /** 出现在哪一页、为什么要这一条（给后来加提示的人看，不显示）。 */
  where: string
}

export const FIRST_USE_TIPS = {
  'selection-translation': {
    title: '发送了什么？',
    body: '选中的英文和前后各一句会发给阿里云 Qwen-MT 翻译。译文是机器给的，仅供参考。',
    where: '整卷页选文翻译。数据外发要让人知道一次（H2 → 常驻缩成「机器译文」标签）。',
  },
  'meaning-recall': {
    title: '看词说义怎么用？',
    body: '给学生看英文，他说出中文意思，你判对错。答错的词会留下，可以生成错词听写。',
    where: '听写工作台「看词说义」。玩法只有第一次需要讲。',
  },
  'match-game': {
    title: '怎么玩？',
    body: '翻两张卡，英文和它的中文意思对上就消掉。点到英文卡会读一遍。',
    where: '学生趣味练习「翻牌消消乐」。玩法只有第一次需要讲。',
  },
  'material-review': {
    title: '怎么对照？',
    body: '点题目，原文跳到它的证据句；点「听原句」或原文里的句子，从那句开始播。',
    where: '听力题本核对答案后的对照。操作只有第一次需要讲（原先常驻一行，电脑和手机两种说法）。',
  },
} satisfies Record<string, FirstUseTipEntry>

export type FirstUseTipId = keyof typeof FIRST_USE_TIPS
