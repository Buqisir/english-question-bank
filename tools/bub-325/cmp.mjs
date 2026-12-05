import { readFileSync } from 'node:fs'
const [a, b] = process.argv.slice(2)
const A = JSON.parse(readFileSync(a + '/summary.json')), B = JSON.parse(readFileSync(b + '/summary.json'))
const norm = d => readFileSync(d, 'utf8').replace(/ style="--pb-writing-cut-top: [0-9.]+px;"/g, '')
let bad = 0
for (const k in A) {
  const png = A[k].png === B[k].png, dom = norm(`${a}/${k}.html`) === norm(`${b}/${k}.html`)
  if (!png || !dom) bad++
  console.log(k, png ? 'png=' : 'PNG≠', dom ? 'dom=' : 'DOM≠')
}
console.log(bad ? `DIFF ${bad}` : 'ALL IDENTICAL')
