import type { StudySession } from '../../services/wordReview.ts'
import type { StudyRun } from './studyPlan.ts'

export const COURSE_BOOK = 'gaokao-core'
/** 停几天回来时「少来一点」先过几个。 */
export const FEWER = 20
const NEW_WORD_MINUTES = 40 / 60

export const minutesText = (minutes: number) => `约 ${Math.max(1, Math.round(minutes))} 分钟`
/** 学几个新词要多久：和服务器一样按一个 40 秒。 */
export const newWordMinutes = (count: number) => count * NEW_WORD_MINUTES
/** 复习几个要多久：整份减去新词的，按比例分。 */
export function reviewMinutes(session: StudySession, count = session.reviews.length) {
  if (!session.reviews.length) return 0
  return Math.max(1, session.estimateMinutes - newWordMinutes(session.newWords.length)) * count / session.reviews.length
}

/** 做完或中途退出后，先在本页把答对的去掉：断网时首页也是对的，联网后再以服务器为准。 */
export function withoutAnswered(session: StudySession, run: StudyRun): StudySession {
  const last = new Map(run.tasks.flatMap((task, index) => run.marks[index] ? [[task.card.senseKey, run.marks[index]] as const] : []))
  const counted = new Set(last.keys())
  const reviews = session.reviews.filter(card => last.get(card.senseKey) !== 'right')
  const newWords = session.newWords.filter(card => last.get(card.senseKey) !== 'right')
  const learned = session.newWords.filter(card => counted.has(card.senseKey)).length
  return {
    ...session, reviews, newWords,
    // 明天几个要等这些作答传到服务器才算得准，先不写。
    tomorrow: counted.size ? null : session.tomorrow,
    estimateMinutes: reviews.length + newWords.length ? Math.round(newWordMinutes(newWords.length) + reviewMinutes(session, reviews.length)) : 0,
    doneToday: { reviewed: session.doneToday.reviewed + session.reviews.filter(card => counted.has(card.senseKey)).length, learned: session.doneToday.learned + learned },
  }
}
