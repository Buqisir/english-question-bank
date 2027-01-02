import { defineRoute } from '../router/index.mjs'
import { readUsedGroups } from './usedGroups.mjs'

// GET /api/used-groups：本人用过的题组和整卷编号。编号只来自本人的记录，没有入参，问不到别人的。
export function createUsedGroupRoutes() {
  return [
    defineRoute('GET', /^\/api\/used-groups$/, ({ response, context }) => {
      response.setHeader('cache-control', 'private, no-store')
      const db = context.openUserDatabase({ readOnly: true })
      try {
        context.sendJson(response, 200, readUsedGroups(db, context.resolveDataUserId(context)))
      } finally {
        db.close()
      }
    }),
  ]
}
