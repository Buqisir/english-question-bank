// server/api.mjs 拆成了下面这些文件（BUB-670）：api.mjs 只管拼装、收请求和启动，函数在各自目录里。
// 要查「接口服务里有 / 没有某段代码」的检查用 readApiSource()，拿到 api.mjs 加这些文件的整份内容。
// 只查拼装（serverRoutes、serverContext、afterPublish、listen）的检查照旧只读 api.mjs。
// 以后再从 api.mjs 搬出文件，要登记进来，不然「不许再有」的断言会漏看它。
// 写成 new URL(…, import.meta.url)，ship-main 才看得出这些检查和这些文件有关，改到时会挑上它们。
import { readFileSync } from 'node:fs'

const API_PARTS = [
  new URL('../../server/api.mjs', import.meta.url),
  new URL('../../server/config.mjs', import.meta.url),
  new URL('../../server/http.mjs', import.meta.url),
  new URL('../../server/user-data/bankDatabase.mjs', import.meta.url),
  new URL('../../server/user-data/userDatabase.mjs', import.meta.url),
  new URL('../../server/search/libraryStores.mjs', import.meta.url),
  new URL('../../server/question-bank/printReady.mjs', import.meta.url),
  new URL('../../server/question-bank/payload.mjs', import.meta.url),
  new URL('../../server/question-bank/savedAnalysis.mjs', import.meta.url),
  new URL('../../server/question-bank/questionGroupCards.mjs', import.meta.url),
  new URL('../../server/question-bank/questionGroupDetail.mjs', import.meta.url),
  new URL('../../server/question-bank/questionGroupList.mjs', import.meta.url),
  new URL('../../server/question-bank/questionGroupWrite.mjs', import.meta.url),
  new URL('../../server/paper-canonical/consumptionAccess.mjs', import.meta.url),
  new URL('../../server/draft-paper/currentDraftStore.mjs', import.meta.url),
  new URL('../../server/paper-sets/paperSetStore.mjs', import.meta.url),
  new URL('../../server/ai-parse/parsePrompts.mjs', import.meta.url),
  new URL('../../server/ai-parse/questionGroupAi.mjs', import.meta.url),
  new URL('../../server/ai-parse/topicSummary.mjs', import.meta.url),
  new URL('../../server/auth/authGate.mjs', import.meta.url),
]

export function readApiSource() {
  return API_PARTS.map((file) => readFileSync(file, 'utf8')).join('\n')
}
