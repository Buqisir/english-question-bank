import type { DockedSheetSnap } from '../../shared-ui/DockedSheet'
import type { AnswerState, MaterialEntry } from './practiceUnits'

/**
 * 按材料练习的状态机（听力题本规划 D：MaterialPractice 拆成一个状态机加三个视图，不改外观）。
 * 纯函数，不碰 localStorage、音频和网络；这些副作用留在 MaterialPractice 里，按状态的变化去做。
 *
 * 阶段只有两个：answer（盲听作答）和 review（核对后对照原文）。分享页的「等答案」不是第三个阶段，
 * 而是 review 阶段里答案还没到（entries 上 answersHidden 还是 true），由 MaterialUnlockView 显示。
 * 这样做的依据见 Moodle 的 interactive 题目行为：状态只由「提交 / 再试一次 / 结束」几种动作推进，
 * 展示怎样由状态推出来，不另存一份。
 */
export type MaterialPhase = 'answer' | 'review'

export type MaterialPracticeState = {
  phase: MaterialPhase
  /** 每题一项，和 entries 同序。 */
  answers: AnswerState[]
  /** 打开了「不限遍数」。 */
  unlimited: boolean
  /** 作答阶段整段播到了头（考场只放一遍）。 */
  heardOnce: boolean
  /** 解析里展开的那道题。 */
  selected: string | null
  /** 进解析后先停在第一道错题上；分享页要等答案取回来才知道哪道错。 */
  focusWrong: boolean
  /** 正在听写哪道题的证据句：这时原文先遮住，对照完、收起后再露出来。 */
  dictating: string | null
  dictationCompared: boolean
  /** 手机底部原文面板的档位。 */
  snap: DockedSheetSnap
  /** 点题后原文停在它的证据句上；每次点都给新对象，同一句也会再滚过去。 */
  reviewedSentence: { index: number } | null
  /** 分享页正在取答案。 */
  unlocking: boolean
  unlockFailed: boolean
  /** 这一次练习（数据底座的 practice_sessions）：从开始作答到核对；重做是新的一次。 */
  session: PracticeSession
}

/** id、startedAt 由调用方给（状态机不碰随机数和时钟）。 */
export type PracticeSession = {
  id: string
  startedAt: string
  plays: number
  /** 作答前已经看过讲评、答案或原文（看完再「重做这段」），做对了不算练会。 */
  revealed: boolean
}

export type MaterialPracticeEvent =
  | { type: 'pick'; index: number; optionId: string }
  | { type: 'toggleUnlimited' }
  | { type: 'heardOnce' }
  | { type: 'unlockStart' }
  | { type: 'unlockDone' }
  | { type: 'unlockFailed' }
  /** checking：核对答案（选了的记为已核对）；false 是「不作答，直接看原文和解析」。 */
  | { type: 'openReview'; checking: boolean }
  | { type: 'redo'; session: { id: string; startedAt: string } }
  /** sentence：这道题证据句的序号，找不到时不动原文位置。 */
  | { type: 'select'; id: string; sentence: number | undefined }
  | { type: 'deselect' }
  | { type: 'focusWrongDone' }
  /** collapseSheet：手机上听写时把原文面板收到最低档。 */
  | { type: 'startDictation'; id: string; collapseSheet: boolean }
  | { type: 'closeDictation' }
  | { type: 'dictationCompared'; compared: boolean }
  | { type: 'snap'; snap: DockedSheetSnap }
  /** 手机上从最低档听原句：面板升到半屏。 */
  | { type: 'raiseSheet' }
  /** 作答阶段从头播了一遍整段。 */
  | { type: 'played' }

export function initialMaterialPractice(answers: readonly AnswerState[], session: { id: string; startedAt: string }): MaterialPracticeState {
  const phase: MaterialPhase = answers.every(answer => answer.checked) ? 'review' : 'answer'
  return {
    phase, answers: [...answers], unlimited: false, heardOnce: false,
    selected: null,
    // 直接以解析打开（我的错题、回到做过的段）也先停在第一道错题上。
    focusWrong: phase === 'review',
    dictating: null, dictationCompared: false, snap: 'peek', reviewedSentence: null,
    unlocking: false, unlockFailed: false,
    session: { ...session, plays: 0, revealed: answers.some(answer => answer.revealed) },
  }
}

export function materialPracticeReducer(state: MaterialPracticeState, event: MaterialPracticeEvent): MaterialPracticeState {
  switch (event.type) {
    case 'pick':
      if (state.phase !== 'answer') return state
      return { ...state, answers: state.answers.map((answer, at) => at === event.index ? { ...answer, choice: event.optionId, checked: false } : answer) }
    case 'toggleUnlimited':
      return { ...state, unlimited: !state.unlimited }
    case 'heardOnce':
      return state.heardOnce || state.phase !== 'answer' ? state : { ...state, heardOnce: true }
    case 'unlockStart':
      return { ...state, unlocking: true, unlockFailed: false }
    case 'unlockDone':
      return { ...state, unlocking: false }
    case 'unlockFailed':
      return { ...state, unlocking: false, unlockFailed: true }
    case 'openReview':
      return {
        ...state,
        answers: event.checking ? state.answers.map(answer => ({ ...answer, checked: answer.choice !== null })) : state.answers,
        selected: null, focusWrong: true, snap: 'peek', phase: 'review',
      }
    case 'redo':
      return {
        ...state, answers: state.answers.map(() => ({ choice: null, checked: false, revealed: true })), heardOnce: false,
        selected: null, dictating: null, phase: 'answer', session: { ...event.session, plays: 0, revealed: true },
      }
    case 'select':
      return { ...state, selected: event.id, reviewedSentence: event.sentence === undefined ? state.reviewedSentence : { index: event.sentence } }
    case 'deselect':
      return { ...state, selected: null }
    case 'focusWrongDone':
      return { ...state, focusWrong: false }
    case 'startDictation':
      return { ...state, dictating: event.id, dictationCompared: false, snap: event.collapseSheet ? 'peek' : state.snap }
    case 'closeDictation':
      return { ...state, dictating: null }
    case 'dictationCompared':
      return state.dictationCompared === event.compared ? state : { ...state, dictationCompared: event.compared }
    case 'snap':
      return state.snap === event.snap ? state : { ...state, snap: event.snap }
    case 'played':
      return state.phase === 'answer' ? { ...state, session: { ...state.session, plays: state.session.plays + 1 } } : state
    case 'raiseSheet':
      return state.snap === 'peek' ? { ...state, snap: 'half' } : state
  }
}

/** 作答阶段按考场只放一遍：听完一遍、没开「不限遍数」就收起播放。 */
export const playbackCapped = (state: MaterialPracticeState) => state.phase === 'answer' && !state.unlimited && state.heardOnce

/** 改动了哪些题的作答（要写本机、告诉页面的）。 */
export function changedAnswers(before: readonly AnswerState[], after: readonly AnswerState[]) {
  return after.flatMap((answer, index) => answer !== before[index] ? [index] : [])
}

/** 一道题核对后的结果。 */
export type QuestionResult = '对' | '错' | '没作答'

export function questionResult(entry: Pick<MaterialEntry, 'question'>, answer: AnswerState): QuestionResult {
  const mine = entry.question.options.find(option => option.optionId === answer.choice)
  return !answer.checked || !mine ? '没作答' : mine.label === entry.question.answer ? '对' : '错'
}
