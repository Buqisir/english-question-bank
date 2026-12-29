// The solver's own check: format and quotes only, never right or wrong (BUB-624).
import { readFileSync } from 'node:fs'
import { solveProblems } from './lib-blind-solve.mjs'

const [command, requestFile, answersFile, ...extra] = process.argv.slice(2)
if (command !== 'check' || !requestFile || !answersFile || extra.length) {
  console.error('Usage: node scripts/import-pipeline/blind-solve.mjs check <request.json> <answers.json>')
  process.exit(1)
}
const problems = solveProblems(JSON.parse(readFileSync(requestFile, 'utf8')), JSON.parse(readFileSync(answersFile, 'utf8')), { unreadableRequired: true })
if (problems.length) {
  console.error(problems.join('\n'))
  process.exit(1)
}
console.log('PASS')
