import type { StudyCard } from '../../services/wordReview.ts'

/**
 * 背词一轮的次序（BUB-405）：先复习，再一组一组学新词；一组 = 每个词「先猜 → 教」，然后整组小测。
 * 答错的在自己那一段的末尾换一种问法再出，答对才算过。这里只算次序，不碰页面和网络；每一步都给一份新的状态，
 * 「改上一个」就是退回上一份。
 */

export type StudyStage = 'review' | 'guess' | 'teach' | 'quiz'
/**
 * 怎么问：choice 看词选意思；listen 听音选意思；fill 看图填词；cloze 没有图，看原句填词；self 自己想再翻。
 */
export type StudyAsk = 'choice' | 'listen' | 'fill' | 'cloze' | 'self'
export type StudyTask = {
  card: StudyCard
  stage: StudyStage
  ask: StudyAsk
  /** 第几段：复习一段，每组新词的「先猜和教」一段、小测一段。 */
  part: number
  /** 答错以后又出的。 */
  again?: boolean
}
export type StudyMark = 'right' | 'wrong'
export type StudyRun = { tasks: StudyTask[]; at: number; marks: Record<number, StudyMark> }

export const GROUP_SIZE = 5
/** 看句子填词要三个词头。 */
const FILL_OPTIONS = 3

const sameWord = (a: StudyCard, b: StudyCard) => a.headword.toLowerCase() === b.headword.toLowerCase()

/** 小测和教的次序错开：刚教完的不马上考（5 个是第 3、5、1、4、2 个）。 */
export function quizOrder(size: number) {
  const all = Array.from({ length: size }, (_, index) => index)
  const even = all.filter(index => index % 2 === 0)
  return [...even.slice(1), ...even.slice(0, 1), ...all.filter(index => index % 2 === 1).reverse()]
}

/** 一个词能怎么考，按先后。group 是同组的词，填词的另外两个选项从里面来。 */
export function quizAsks(card: StudyCard, group: readonly StudyCard[], audible: boolean): StudyAsk[] {
  const canFill = group.filter(other => !sameWord(other, card)).length >= FILL_OPTIONS - 1
  const asks: StudyAsk[] = []
  if (canFill && card.altImage?.en && card.altImage.highlight) asks.push('fill')
  if (card.choices && audible) asks.push('listen')
  if (canFill && card.example && !asks.includes('fill')) asks.push('cloze')
  if (card.choices) asks.push('choice')
  return asks.length ? asks : ['self']
}

const canHear = (card: StudyCard) => Boolean(card.audio?.uk ?? card.audio?.us)

export function planRun({ reviews, newWords }: { reviews: readonly StudyCard[]; newWords: readonly StudyCard[] }): StudyRun {
  const tasks: StudyTask[] = reviews.map(card => ({ card, stage: 'review', ask: card.ask === 'choice' && card.choices ? 'choice' : 'self', part: 0 }))
  for (let start = 0, part = 1; start < newWords.length; start += GROUP_SIZE, part += 2) {
    const group = newWords.slice(start, start + GROUP_SIZE)
    for (const card of group) {
      tasks.push({ card, stage: 'guess', ask: card.choices ? 'choice' : 'self', part }, { card, stage: 'teach', ask: 'self', part })
    }
    quizOrder(group.length).forEach((index, turn) => {
      const asks = quizAsks(group[index], group, canHear(group[index]))
      // 看图填词和听音轮着来；只会一种的就用那一种。
      const ask = turn % 2 && asks.includes('listen') ? 'listen' : asks[0]
      tasks.push({ card: group[index], stage: 'quiz', ask, part: part + 1 })
    })
  }
  return { tasks, at: 0, marks: {} }
}

export const currentTask = (run: StudyRun): StudyTask | null => run.tasks[run.at] ?? null

/** 这一组的词（填词的选项从里面来）。 */
export function groupOf(run: StudyRun, task: StudyTask): StudyCard[] {
  const teachPart = task.stage === 'quiz' ? task.part - 1 : task.part
  return run.tasks.filter(item => item.part === teachPart && item.stage === 'guess').map(item => item.card)
}

/** 填词的三个选项：它自己和同组另外两个，次序按词定，重进不变。 */
export function fillOptions(card: StudyCard, group: readonly StudyCard[]): string[] {
  const others = group.filter(other => !sameWord(other, card)).map(other => other.headword)
  const seed = [...card.senseKey].reduce((sum, letter) => sum + letter.charCodeAt(0), 0)
  const first = others[seed % others.length]
  const rest = others.filter(word => word !== first)
  const options = [first, rest[(seed >> 2) % rest.length]]
  options.splice(seed % FILL_OPTIONS, 0, card.headword)
  return options
}

/** 答错的换一种问法。 */
function askAgain(run: StudyRun, task: StudyTask): StudyAsk {
  if (task.stage === 'review') return task.ask === 'self' && task.card.choices ? 'choice' : 'self'
  const asks = quizAsks(task.card, groupOf(run, task), canHear(task.card))
  return asks[(asks.indexOf(task.ask) + 1) % asks.length]
}

export const mark = (run: StudyRun, value: StudyMark): StudyRun => ({ ...run, marks: { ...run.marks, [run.at]: value } })

/** 往下走一步。复习和小测里答错的，排到这一段末尾再出。 */
export function advance(run: StudyRun): StudyRun {
  const task = currentTask(run)
  if (!task) return run
  if (run.marks[run.at] !== 'wrong' || task.stage === 'guess' || task.stage === 'teach') return { ...run, at: run.at + 1 }
  const end = run.tasks.findLastIndex(item => item.part === task.part) + 1
  const again: StudyTask = { ...task, ask: askAgain(run, task), again: true }
  return { ...run, at: run.at + 1, tasks: [...run.tasks.slice(0, end), again, ...run.tasks.slice(end)] }
}

/** 猜对了又说「早就认识」：不教，也不考。 */
export function skipKnown(run: StudyRun): StudyRun {
  const task = currentTask(run)
  if (task?.stage !== 'guess') return run
  return {
    at: run.at + 1, marks: { ...run.marks, [run.at]: 'right' },
    tasks: run.tasks.filter((item, index) => index <= run.at || item.card !== task.card),
  }
}

/** 顶上那条进度：复习按题数，教按词数，小测按题数。 */
export function progressOf(run: StudyRun): { label: string; marks: ('new' | StudyMark)[]; current: number } {
  const task = currentTask(run)
  if (!task) return { label: '', marks: [], current: 0 }
  const part = run.tasks.flatMap((item, index) => item.part === task.part && (item.stage !== 'teach') ? [index] : [])
  if (task.stage === 'review' || task.stage === 'quiz') {
    const current = part.indexOf(run.at)
    return { label: `${task.stage === 'quiz' ? '小测 ' : ''}${current + 1}/${part.length}`, marks: part.map(index => run.marks[index] ?? 'new'), current }
  }
  const current = part.findIndex(index => run.tasks[index].card === task.card)
  return { label: `新词 ${current + 1}/${part.length}`, marks: part.map((_, index) => index < current ? 'right' : 'new'), current }
}

export type StudyResult = { reviewed: number; firstTry: number; learned: number; missed: StudyCard[] }

/** 做到现在的结果：复习几个、一次想起几个、新学几个、哪几个还要再看一眼。 */
export function resultOf(run: StudyRun): StudyResult {
  const done = run.tasks.flatMap((task, index) => run.marks[index] ? [{ task, right: run.marks[index] === 'right' }] : [])
  const reviews = done.filter(({ task }) => task.stage === 'review' && !task.again)
  const quizzes = done.filter(({ task }) => task.stage === 'quiz')
  return {
    reviewed: reviews.length,
    firstTry: reviews.filter(({ right }) => right).length,
    learned: new Set(quizzes.map(({ task }) => task.card)).size,
    missed: [...new Set([...reviews, ...quizzes].filter(({ right }) => !right).map(({ task }) => task.card))],
  }
}

/** 今天零点到那天零点差几天，按学生本地日。 */
export function daysUntil(iso: string, from = new Date()) {
  const day = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000
  return Math.max(1, day(new Date(iso)) - day(from))
}
export const comeBackText = (days: number) => days <= 1 ? '明天再来' : `${days} 天后再来`
