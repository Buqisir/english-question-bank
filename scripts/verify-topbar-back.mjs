#!/usr/bin/env node
/**
 * 顶栏返回键回到来处（Owner 2026-12-10，顶栏合并遗留 a）。
 * 守三件事：
 *  1. 没有站内来处（直接打开、新标签、分享链接进来，history.state 里没有 eqbBack）时绝不 history.back()，免得退出站外；
 *  2. 键上的字最长到「返回个人空间」，来处名字长了只写「返回」；
 *  3. 站内 pushState 都记来处，replace 不改来处。
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(path.join(rootDir, rel), 'utf8')
let failed = 0
function assert(name, condition, details = '') {
  if (condition) console.log(`PASS ${name}`)
  else {
    failed += 1
    console.error(`FAIL ${name}${details ? `\n  ${details}` : ''}`)
  }
}

const { backLabel, backOriginState, originName, readBackOrigin } =
  await import(pathToFileURL(path.join(rootDir, 'app/src/components/backOrigin.ts')).href)

// 1. 站外进来：没有来处。
for (const state of [null, undefined, {}, { otterFromSelection: true }, { listReturnOrigin: { search: '' } }, { eqbBack: null }, { eqbBack: 'x' }]) {
  assert(`no in-app origin for state ${JSON.stringify(state)}`, readBackOrigin(state) === null)
}
assert('in-app origin is read back', readBackOrigin({ eqbBack: { label: '个人空间' } })?.label === '个人空间')

// 2. 键上的字。
assert('返回找题', backLabel(originName('')) === '返回找题')
assert('返回个人空间', backLabel(originName('?view=my-space')) === '返回个人空间')
assert('听力题本 section names itself', backLabel(originName('?view=my-space&spaceSection=listening-notebooks')) === '返回听力题本')
assert('生词本', backLabel(originName('?view=vocabulary-notebook')) === '返回生词本')
assert('unknown view falls back to plain 返回', backLabel(originName('?view=something-new')) === '返回')
assert('names longer than 4 characters write only 返回', backLabel('很长很长的名字') === '返回')
for (const view of ['browse', 'detail', 'paper-browse', 'draft-paper', 'my-space', 'vocabulary-notebook', 'vocabulary-review',
  'vocabulary-dictation-workbench', 'vocabulary-practice', 'listening-notebook', 'word', 'ops-review', 'word-frequency', 'paper-vocabulary', 'mistakes']) {
  const label = backLabel(originName(`?view=${view}`))
  assert(`label for ${view} is at most 返回个人空间 long`, [...label].length <= [...'返回个人空间'].length && label.startsWith('返回'), label)
}
assert('push state carries the origin', backOriginState('?view=my-space').eqbBack.label === '个人空间')

// 3. 接线：返回键只在有来处时 history.back()；navigate 只在 push 时记来处；两处手写 pushState 也记。
const topbar = read('app/src/components/AppTopbar.tsx')
assert('AppTopbar reads the origin before going back',
  /: backOrigin\s*\?\s*\{[^}]*window\.history\.back\(\)/.test(topbar))
assert('AppTopbar calls history.back() only once (inside the origin branch)', topbar.split('window.history.back()').length === 2)
assert('personal-space section pages fall back to 个人空间', topbar.includes("{ label: '返回个人空间', onClick: props.onReturnToMySpace ?? props.onOpenMySpace }"))
// 退路用 replace：没有来处时回个人空间不推新记录，免得浏览器后退和返回键在两页之间打转。
const appSource = read('app/src/App.tsx')
assert('fallback to 个人空间 replaces the entry', /const returnToMySpace = useCallback\(\(\) => \{[\s\S]{0,300}\{ replace: true \}\)/.test(appSource)
  && appSource.includes('onReturnToMySpace: returnToMySpace'))
const app = read('app/src/App.tsx')
assert('navigate records the origin on push only', app.includes('if (!options.replace) Object.assign(state, backOriginState(fromSearch))'))
assert('replace onto another page drops the old origin', app.includes('else if (parseAppRoute(url.search).view !== parseAppRoute(fromSearch).view) delete state.eqbBack'))
assert('directly opened paper word list returns to the list by replace', app.includes('onOpenList={() => openVocabularyNotebook(null, { replace: !readBackOrigin() })}'))
// 自己管返回的页不交给 history.back()：草稿卷（draftReturnOrigin 恢复滚动）、听写（先存完再走）、错题打开一道题时、试卷审核。
assert('draft workbench keeps its own origin return and only borrows the label (scope-checked in App)',
  (read('app/src/features/draft-paper/DraftPaperWorkbench.tsx').match(/backLabel=\{props\.backLabel\}/g) ?? []).length === 3
  && read('app/src/App.tsx').includes('backLabel={backLabel(originName(readDraftReturnOrigin(window.history.state?.draftReturnOrigin, draftReturnScope)?.search'))
assert('dictation leaves through leaveWorkbench', read('app/src/features/vocabulary-dictation-workbench/VocabularyDictationWorkbench.tsx').includes('backLabel="返回过生词"'))
assert('opened mistake goes back to the list first', read('app/src/features/mistakes/MistakesPage.tsx').includes("backLabel={close ? '返回错题列表' : undefined}"))
assert('a page-owned label wins over history.back()', /const back = props\.backLabel !== undefined\s*\?\s*\{ label: props\.backLabel, onClick: props\.onBack \}/.test(topbar))
assert('selection → dictionary push records the origin',
  read('app/src/features/paper-browse/selection/usePaperSelectionTranslation.tsx').includes('otterFromSelection: true, ...origin'))

// 激活态（BUB-727「只靠反白」）：当前项换实心图标、不垫灰底，悬停和别的项一样走滑块；aria-current 保留。
assert('the hover slider covers the current item too', topbar.includes('itemSelector=".ghost-button, .eqb-button"'))
assert('no grey block under the current item', !/\[aria-current\][^{]*\{[^}]*background/.test(read('app/src/components/AppTopbar.css')))
assert('nav items with a solid icon also pass selected', (topbar.match(/variant=\{[^}]+\} \/>\}\n\s+selected=\{/g) ?? []).length === 3)
assert('aria-current stays on nav items', (topbar.match(/aria-current=/g) ?? []).length >= 2)

if (failed) {
  console.error(`\n${failed} topbar-back check(s) failed`)
  process.exit(1)
}
console.log('\ntopbar-back verify passed')
