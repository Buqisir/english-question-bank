import { createContext, type RefObject } from 'react'

/** 这次查词从哪一刻等起（performance.now()）。词条查完没有、接着查拆词卡时，灰块接着出，不重新数 300ms（BUB-820）。 */
export const LookupStartContext = createContext<RefObject<number | undefined>>({ current: undefined })
