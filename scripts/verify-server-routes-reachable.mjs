// 每个接口都真的走得到（BUB-654）：路由按登记次序只走第一条对得上的。12-23 查出老师的听写单和学生的听写记录
// 用了同一个 POST 地址，学生的听写一条也没存进去过，只装其中一组路由的检查都看不出来。这里查整台服务器的登记表。
import assert from 'node:assert/strict'

const { serverRoutes } = await import('../server/api.mjs')
/** 没有变量的地址写得出原样；有变量的只比写法一不一样。 */
const literalPath = pattern => {
  const path = pattern.source.replace(/^\^|\$$/g, '').replaceAll('\\/', '/').replaceAll('\\.', '.')
  return /[\\()[\]{}?*+|^$]/.test(path) ? null : path
}
const shadowed = []
serverRoutes.forEach((route, index) => {
  const path = literalPath(route.pattern)
  const first = serverRoutes.findIndex(other => other.method === route.method
    && (other.pattern.source === route.pattern.source || (path !== null && other.pattern.test(path))))
  if (first !== index) shadowed.push(`${route.method} ${route.pattern.source}  被前面的 ${serverRoutes[first].pattern.source} 挡住`)
})
assert.ok(serverRoutes.length > 100)
assert.deepEqual(shadowed, [])
console.log(`server routes reachable (${serverRoutes.length})`)
process.exit(0)
