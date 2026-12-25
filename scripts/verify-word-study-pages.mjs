// 獭獭背词的页面（BUB-405，Chromium，真词书 + 真复习服务端）：走完一整份、撤销、断网背完再联网、键盘、停几天回来、
// 没有选项 / 没有图 / 没有录音的词、设置、中途退出和刷新、两个标签页同时补发、换账号、各种窗口都不溢出。不写死哪个词是什么意思：词书重建后会变。
// 带一个目录参数时另存截图：node scripts/verify-word-study-pages.mjs <目录>
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { answerTask, chromium, connect, createStudent, readTask, serveBuild, servePage, studyPageMain } from './lib/wordStudyWorld.mjs'

const shots = process.argv[2]
if (shots) mkdirSync(shots, { recursive: true })
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }
const DESKTOP = { viewport: { width: 1470, height: 801 } }
const SIZES = [[390, 844], [390, 664], [375, 553], [1470, 801]]

const site = await servePage('verify-word-study', studyPageMain)
const browser = await chromium.launch({ channel: 'chromium' })
const students = []
async function world(prepare, options = PHONE) {
  const student = createStudent()
  students.push(student)
  prepare?.(student)
  const link = await connect(browser, student, options)
  const page = await link.open()
  await page.goto(`${site.origin}/check`)
  await page.locator('.word-study-home:not([aria-hidden])').waitFor()
  return { student, page, ...link }
}
const begin = page => page.getByRole('button', { name: '开始背' }).click()
const studying = page => page.locator('.word-study-bar').count()
const pending = page => page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('eqb.study-outbox.v1|')).length)
const allSent = page => page.waitForFunction(() => !Object.keys(localStorage).some(key => key.startsWith('eqb.study-outbox.v1|')))
const reconnect = page => page.evaluate(() => window.dispatchEvent(new Event('online')))
const counts = page => page.locator('.lphone-today p').innerText()
const total = session => session.reviews.length + session.newWords.length
const FORBIDDEN = /积压|逾期|欠|落下|连续|打卡|排名|错误|答错/
async function shot(page, name) {
  if (!shots) return
  await page.evaluate(() => Promise.all([document.fonts.ready, ...document.getAnimations().map(item => item.finished.catch(() => {}))]))
  await page.waitForFunction(() => [...document.images].every(image => image.complete))
  await page.screenshot({ path: `${shots}/${name}.png` })
}
/** 不横向滚；做题时也不竖着滚，键都在屏幕里。 */
async function fits(page, name, { scrolls = false } = {}) {
  const size = await page.evaluate(() => {
    const root = document.documentElement
    const bar = document.querySelector('.word-study-bar')?.getBoundingClientRect()
    const hidden = [...document.querySelectorAll('.word-study-body *')].filter(node => node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).display !== 'inline').map(node => node.className)
    return { wide: root.scrollWidth - innerWidth, tall: bar ? root.scrollHeight - innerHeight : 0, below: bar ? Math.round(innerHeight - bar.bottom) : 0, hidden }
  })
  assert.ok(size.wide <= 0, `${name} 横向多出 ${size.wide}`)
  assert.ok(scrolls || size.tall <= 0, `${name} 竖向多出 ${size.tall}`)
  assert.equal(size.below, 0, `${name} 作答区没贴底边`)
  assert.deepEqual(size.hidden, [], `${name} 有内容比框宽`)
}

/**
 * 正式构建按代码包排样式表，背词那份可能排在听力那份前面，和开发时不一样（2026-12-24 底栏的键和进度条就这样被撑满过）。
 * 把它放最前、放最后各算一遍，不一样的就是靠写在后面才生效的：给那条选择器加重一级。
 */
async function anyOrder(page, name) {
  const wrong = await page.evaluate(() => {
    const sheet = [...document.querySelectorAll('style[data-vite-dev-id]')].find(node => node.dataset.viteDevId.endsWith('/wordReview.css'))
    if (!sheet) return ['找不到 wordReview.css']
    const still = document.head.appendChild(document.createElement('style'))
    still.textContent = '*,*::before,*::after{animation:none!important;transition:none!important}'
    const nodes = [...document.querySelectorAll('#root *, .eqb-sheet *')]
    const snap = () => nodes.map(node => { const style = getComputedStyle(node); return Object.fromEntries([...style].map(key => [key, style.getPropertyValue(key)])) })
    const next = sheet.nextSibling
    const parent = sheet.parentNode
    document.head.append(sheet)
    const last = snap()
    document.head.prepend(sheet)
    const first = snap()
    parent.insertBefore(sheet, next)
    still.remove()
    return nodes.flatMap((node, index) => {
      const keys = Object.keys(last[index]).filter(key => last[index][key] !== first[index][key])
      return keys.length ? [`${node.tagName} ${node.getAttribute('class')}：${keys.slice(0, 6).map(key => `${key} ${last[index][key]} / ${first[index][key]}`).join('；')}`] : []
    })
  })
  assert.deepEqual(wrong, [], `${name} 有样式靠排在后面才生效`)
}

/** 一整份：复习、两组新词，有对有错；每次作答服务器都记了，答案不先露出来，首页的数和服务器一样。 */
async function wholeSession() {
  const { student, page, state, context } = await world(it => it.study(3))
  const today = student.session()
  assert.ok(today.reviews.length > 0 && today.newWords.length === 10, '这一份里要有复习和两组新词')
  assert.match(await counts(page), new RegExp(`复习 ${today.reviews.length} 个，新词 10 个`))
  assert.equal(student.runtime.summary('u1', student.zone).plan.reviews, today.reviews.length)
  const before = student.logs()
  // 背完页写过的每一个「明天大约几个」都记下来：先写错再跳也算错。
  await page.evaluate(() => {
    window.__tomorrows = []
    new MutationObserver(() => {
      const text = document.querySelector('.word-study-tomorrow')?.textContent
      if (text && window.__tomorrows.at(-1) !== text) window.__tomorrows.push(text)
    }).observe(document.body, { childList: true, subtree: true, characterData: true })
  })
  await begin(page)
  const seen = []
  const firstTime = new Set()
  let recorded = 0
  for (let step = 0; await studying(page) && !await page.locator('.word-study-summary').count(); step += 1) {
    assert.ok(step < 200, '背不完')
    const now = await readTask(page, state.cards)
    if (now.ask !== 'answer') {
      const leak = await page.evaluate(() => [...document.querySelectorAll('.word-study [alt], .word-study [aria-label], .word-study [title]')].map(node => `${node.getAttribute('alt') ?? ''} ${node.getAttribute('aria-label') ?? ''} ${node.getAttribute('title') ?? ''}`).join('|'))
      assert.ok(!leak.includes(now.card.gloss), `答题前露出意思：${leak}`)
      if (now.ask === 'fill' || now.ask === 'cloze') assert.ok(!now.sentence.toLowerCase().includes(now.card.headword.toLowerCase()), `挖空的句子里还有答案：${now.sentence}`)
    }
    // 每四题错一次；再出的那次答对。
    const task = await answerTask(page, state.cards, { right: step % 4 !== 1, known: step % 7 === 0 })
    seen.push(task)
    if (task.ask === 'answer') continue
    const key = task.card.senseKey
    if (task.title === '复习') recorded += 1
    else if (task.progress.startsWith('新词') ? step % 7 === 0 && step % 4 !== 1 : !firstTime.has(key)) { recorded += 1; firstTime.add(key) }
    else if (task.progress.startsWith('小测')) firstTime.add(key)
  }
  const asks = new Set(seen.map(task => task.ask))
  for (const ask of ['choice', 'fill', 'listen', 'self']) assert.ok(asks.has(ask), `没问到 ${ask}`)
  assert.ok(seen.findIndex(task => task.title !== '复习') >= today.reviews.length, '先复习完再学新词')
  await page.getByText('今天背完了').waitFor()
  await allSent(page)
  assert.equal(student.logs() - before, recorded, '记下的条数和作答对得上')
  assert.ok(!FORBIDDEN.test(await page.locator('body').innerText()))
  // 明天几个等这一轮传完才写，写的就是服务器的数；回首页还是这个数。
  const tomorrow = `明天大约 ${student.session().tomorrow.count} 个`
  await page.locator('.word-study-tomorrow').getByText(tomorrow).waitFor()
  assert.equal(await page.evaluate(() => window.__tomorrows.length), 1, '「明天大约几个」写了又改')
  await shot(page, '背完了')
  await page.getByRole('button', { name: '完成' }).click()
  await page.getByRole('heading', { name: '今天背完了' }).waitFor()
  await page.getByText(tomorrow).waitFor()
  assert.equal(total(student.session()), 0)
  await page.getByRole('button', { name: '再学 5 个新词' }).click()
  await page.getByText('新词 1/5').waitFor()
  assert.deepEqual(state.pageErrors, [])
  await context.close()
}

/** 撤销：没发出去的从本机拿掉；发出去的服务器撤；断网撤不了就留在原地。只能撤一步。 */
async function undo() {
  const { student, page, state, context } = await world(it => it.study(3))
  const before = student.logs()
  await begin(page)
  assert.equal(await page.getByRole('button', { name: '改上一个' }).count(), 0)
  const first = await answerTask(page, state.cards, { right: false })
  await allSent(page)
  assert.equal(student.logs(), before + 1)
  await page.getByRole('button', { name: '改上一个' }).click()
  await page.waitForFunction(word => document.querySelector('.word-study-body h1')?.textContent === word, first.head)
  assert.equal(student.logs(), before, '服务器那条撤掉了')
  assert.equal(await page.getByRole('button', { name: '改上一个' }).count(), 0, '只能撤一步')
  assert.match((await readTask(page, state.cards)).progress, new RegExp(`^1/${student.session().reviews.length}$`), '末尾多排的那次也收回')
  // 断网：发出去过的撤不了，不让重答。
  await answerTask(page, state.cards)
  await allSent(page)
  const second = await readTask(page, state.cards)
  state.mode = 'offline'
  await page.getByRole('button', { name: '改上一个' }).click()
  await page.getByText('没撤成，联网后再点一次').waitFor()
  assert.equal((await readTask(page, state.cards)).head, second.head)
  await shot(page, '没撤成')
  state.mode = 'ok'
  await page.getByRole('button', { name: '改上一个' }).click()
  await page.waitForFunction(word => document.querySelector('.word-study-body h1')?.textContent === word, first.head)
  assert.equal(student.logs(), before)
  // 断网时答的，没发出去：直接从本机拿掉。
  state.mode = 'offline'
  await answerTask(page, state.cards)
  assert.equal(await pending(page), 1)
  await page.waitForTimeout(100)
  await context.close()
}

/** 断网把取到的这一份背完，再联网：条数和卡都对得上，图和录音也还在。 */
async function offline() {
  const { student, page, state, context } = await world(it => it.study(2))
  const before = student.logs()
  // 图和录音都取好了才断网：networkidle 早就到过一次，等不到后面这些。
  const pictures = [...state.cards.values()].flatMap(card => [card.image?.src, card.altImage?.src]).filter(Boolean)
  const got = new Set()
  page.on('requestfinished', request => got.add(new URL(request.url()).pathname))
  await begin(page)
  for (let tries = 0; pictures.some(src => !got.has(src)); tries += 1) {
    assert.ok(tries < 100, `这些图没有先取好：${pictures.filter(src => !got.has(src))}`)
    await page.waitForTimeout(100)
  }
  await page.waitForLoadState('networkidle')
  state.mode = 'offline'
  for (const files of ['**/vocabulary-assets/**', '**/brand/scenes/**']) await context.route(files, route => route.abort('internetdisconnected'))
  let broken = 0
  while (await studying(page) && !await page.locator('.word-study-summary').count()) {
    broken += await page.evaluate(() => [...document.querySelectorAll('.eqb-review-card img')].filter(image => image.complete && !image.naturalWidth).length)
    await answerTask(page, state.cards)
  }
  assert.equal(broken, 0, '断网时图还能画')
  await page.waitForFunction(() => document.querySelector('.word-study-summary img')?.naturalWidth > 0, null, { timeout: 1000 }).catch(() => assert.fail('背完页的獭獭没有先取好'))
  const waiting = await pending(page)
  await page.getByText(`还有 ${waiting} 条没传上，联网后自动补传`).waitFor()
  assert.equal(await page.getByText('明天大约').count(), 0, '没传上时不写明天几个')
  await shot(page, '断网背完')
  await page.getByRole('button', { name: '完成' }).click()
  await page.getByRole('heading', { name: '今天背完了' }).waitFor()
  assert.equal(student.logs(), before)
  state.mode = 'ok'
  await reconnect(page)
  await allSent(page)
  assert.equal(student.logs(), before + waiting)
  assert.equal(await page.getByText('没传上').count(), 0)
  assert.equal(total(student.session()), 0)
  assert.deepEqual(state.pageErrors, [])
  await context.close()
}

/** 电脑：1/2/3 选，空格翻面，左右和上下评分，Z 撤销；题在中间一栏。 */
async function keyboard() {
  const { student, page, state, context } = await world(it => { it.study(2); it.runtime.savePrefs('u1', { checkMode: 'self' }) }, DESKTOP)
  const before = student.logs()
  await begin(page)
  const head = () => page.locator('.word-study-body h1').innerText()
  const [first] = [await head()]
  await page.keyboard.press('Space')
  await page.getByRole('button', { name: /记得/ }).waitFor()
  await shot(page, '电脑-答案面')
  await page.keyboard.press('ArrowRight')
  await page.waitForFunction(word => document.querySelector('.word-study-body h1')?.textContent !== word, first)
  await allSent(page)
  await page.keyboard.press('z')
  await page.waitForFunction(word => document.querySelector('.word-study-body h1')?.textContent === word, first)
  assert.equal(student.logs(), before)
  for (const key of ['ArrowLeft', 'ArrowDown', 'ArrowUp']) {
    const word = await head()
    await page.keyboard.press('Space')
    await page.getByRole('button', { name: /记得/ }).waitFor()
    await page.keyboard.press(key)
    await page.waitForFunction(value => document.querySelector('.word-study-body h1')?.textContent !== value, word)
  }
  await allSent(page)
  assert.deepEqual(student.db.prepare('SELECT rating FROM word_review_log ORDER BY rowid DESC LIMIT 3').all().map(row => row.rating), [3, 1, 1])
  await page.getByRole('button', { name: '退出' }).click()
  await page.getByRole('button', { name: /只学新词/ }).click()
  const task = await readTask(page, state.cards)
  await page.keyboard.press(String(task.right + 1))
  await page.getByRole('button', { name: '学一下' }).waitFor()
  await page.keyboard.press('Space')
  await page.getByRole('button', { name: '下一个词' }).waitFor()
  await page.keyboard.press('Space')
  await page.getByText('新词 2/5').waitFor()
  assert.deepEqual(state.pageErrors, [])
  await context.close()
}

/** 停几天回来：不给新词，不说停了几天。 */
async function comeBack() {
  const { student, page, context } = await world(it => it.study(20, { skip: 6 }))
  const session = student.session()
  assert.equal(session.mode, 'back')
  const text = await page.locator('main').innerText()
  assert.match(text, new RegExp(`先把最容易捡回来的 ${session.reviews.length} 个过一遍`))
  assert.ok(!FORBIDDEN.test(text) && !/\d+ 天/.test(text), text)
  assert.equal(await page.getByRole('button', { name: /只学新词/ }).count(), 0)
  assert.equal(await page.getByRole('button', { name: /少来一点/ }).count(), session.reviews.length > 20 ? 1 : 0)
  await shot(page, '停几天回来')
  await context.close()
}

const LONG = { headword: 'responsibility', gloss: '（对某人、某事或某项工作负有的）责任；（社会、道义上的）义务', glossFull: '责任；义务' }
/** 难排的卡：长词、长释义、没有图、没有录音、生词本里没有选项的词。每种窗口都不溢出。 */
async function awkward([width, height]) {
  const name = `${width}x${height}`
  // 每次抽到的词不同，有的词没有配图：要图的两张从有图的词里挑。
  const edit = session => {
    const pictured = session.reviews.filter(card => card.image)
    const same = pictured.find(card => session.reviews.indexOf(card) > 1)
    assert.ok(same, '夹具里没有带图的复习词')
    return {
    ...session,
    reviews: session.reviews.map((card, index) => index === 0 ? {
      ...card, ...LONG, ask: 'choice', choices: [{ text: LONG.gloss, right: true, fromHeadword: null }, { text: '国际性的；两国或多国之间的（交流、合作）', right: false, fromHeadword: 'international' }, { text: '在（船、飞机、火车等）上；登上', right: false, fromHeadword: 'aboard' }],
      image: { ...pictured[0].image, en: 'It is my responsibility to water the flowers in the classroom every day.', zh: '每天给教室里的花浇水是我的责任。', highlight: 'responsibility', target: { start: 9, end: 23 } },
      example: { en: 'Parents have a responsibility to see that their children are taught to think for themselves instead of simply following what everyone else around them happens to be doing.', zh: null, target: { start: 15, end: 29 }, from: card.example?.from ?? null },
    } : index === 1 ? { ...card, ask: 'self', image: null, altImage: null, audio: null }
      // 真题句子和配图的句子是同一句。
      : card === same ? { ...card, ask: 'self', example: { en: card.image.en, zh: null, target: card.image.target, from: card.example?.from ?? null } } : card),
    }
  }
  const { page, state, context } = await world(it => { it.study(3); for (const word of ['glimmer', 'wander', 'quiver']) it.collect(word) },
    { viewport: { width, height }, ...(width < 700 && { isMobile: true, hasTouch: true }), edit })
  await fits(page, `${name} 首页`)
  await anyOrder(page, `${name} 首页`)
  await shot(page, `${name}-首页`)
  await begin(page)
  const seen = new Set()
  for (let step = 0; await studying(page) && !await page.locator('.word-study-summary').count(); step += 1) {
    const task = await readTask(page, state.cards)
    const label = `${task.title}-${task.ask}${task.card?.choices ? '' : '-没选项'}${task.head === LONG.headword ? '-长词' : ''}${task.card && !task.card.image ? '-没图' : ''}${task.card?.image && task.card.example?.en === task.card.image.en ? '-同一句' : ''}`
    if (task.ask === 'fill') {
      const { en, target } = task.card.altImage
      const form = en.slice(target.start, target.end)
      assert.ok(form.toLowerCase() === (task.head ?? task.card.headword + task.ending).toLowerCase() || !task.ending, `${form} 的词尾印成了 ${task.ending}`)
      if (['s', 'ed', 'ing'].includes(form.slice(task.card.headword.length)) && form.toLowerCase().startsWith(task.card.headword.toLowerCase())) assert.ok(task.ending, `${form} 该印词尾`)
    }
    await fits(page, `${name} ${label}`)
    if (!seen.has(label)) { seen.add(label); await anyOrder(page, `${name} ${label}`); await shot(page, `${name}-${label}`) }
    if (task.ask === 'self' && !seen.has(`翻${label}`)) {
      seen.add(`翻${label}`)
      await page.getByRole('button', { name: '看意思' }).click()
      await fits(page, `${name} 翻开 ${label}`)
      const sentences = await page.locator('.eqb-review-card-sentence').allInnerTexts()
      assert.equal(new Set(sentences).size, sentences.length, `同一句出了两次：${sentences}`)
      await shot(page, `${name}-翻开-${label}`)
      await anyOrder(page, `${name} 翻开 ${label}`)
      await page.getByRole('button', { name: /记得|下一个词/ }).click()
      await page.locator('.word-study-body').waitFor()
      continue
    }
    if (task.ask !== 'answer' && !seen.has(`错${label}`) && task.ask !== 'self' && !task.progress.startsWith('新词')) {
      seen.add(`错${label}`)
      await page.locator('.eqb-choice').nth((task.right + 1) % 3).click()
      await page.getByText('这轮末尾再问一次').waitFor()
      await fits(page, `${name} 选错 ${label}`)
      await shot(page, `${name}-选错-${label}`)
      await anyOrder(page, `${name} 选错 ${label}`)
      await page.getByRole('button', { name: '下一个' }).click()
      await page.getByText('这轮末尾再问一次').waitFor({ state: 'detached' })
      continue
    }
    if ((task.ask === 'fill' || task.ask === 'cloze') && !seen.has(`填${label}`)) {
      seen.add(`填${label}`)
      const places = () => page.evaluate(() => ['.eqb-review-card img', '.eqb-review-card-sentence', '.eqb-review-card figcaption', '.eqb-choices'].map(name => {
        const box = document.querySelector(name)?.getBoundingClientRect()
        return box && [name, box.top, ...(name.endsWith('sentence') ? [] : [box.height])].map(value => typeof value === 'number' ? Math.round(value) : value)
      }))
      const before = await places()
      await page.locator('.eqb-choice').nth(task.right).click()
      await page.locator('.eqb-review-card-filled').waitFor()
      assert.deepEqual(await places(), before, `${name} ${label} 填上以后图或句子动了`)
      if (shots) await page.screenshot({ path: `${shots}/${name}-填上-${label}.png` })
      await page.waitForFunction(() => !document.querySelector('.word-study-next'))
      continue
    }
    await answerTask(page, state.cards)
  }
  assert.ok([...seen].some(label => label.includes('cloze')), '生词本的新词要看句子填词')
  await fits(page, `${name} 背完了`, { scrolls: true })
  await shot(page, `${name}-背完了`)
  await anyOrder(page, `${name} 背完了`)
  assert.deepEqual(state.pageErrors, [])
  await context.close()
}

/** 设置：改一项存一项，存不上改回去；什么都不选时让人去选。 */
async function settings() {
  const { student, page, state, context } = await world()
  await page.getByRole('button', { name: /^背词设置/ }).click()
  await page.getByRole('radio', { name: '20 分钟' }).click()
  await page.waitForFunction(() => document.querySelector('.word-study-settings-tile span').textContent.includes('20 分钟'))
  assert.equal(student.session().prefs.dailyMinutes, 20)
  await shot(page, '设置')
  await anyOrder(page, '设置')
  state.mode = 'broken'
  await page.getByRole('radio', { name: '美音' }).click()
  await page.getByText('没存上，联网后再改一次').waitFor()
  assert.equal(await page.getByRole('radio', { name: '英音' }).getAttribute('aria-checked'), 'true')
  state.mode = 'ok'
  await page.getByRole('checkbox', { name: /高中课标词/ }).click()
  await page.getByRole('checkbox', { name: /我的生词本/ }).click()
  await page.getByRole('button', { name: '好了' }).click()
  await page.getByText('还没选要背的词').waitFor()
  await shot(page, '没选词')
  assert.deepEqual(student.session().prefs.books, [])
  await context.close()
}

/** 中途离开：返回手势、整页刷新、切到后台，答过的都不再出。 */
async function leaveAndReturn() {
  const { student, page, state, context } = await world(it => it.study(3))
  const count = student.session().reviews.length
  await begin(page)
  await answerTask(page, state.cards)
  await answerTask(page, state.cards)
  // 切到后台再回来：还在这一张。
  const head = await page.locator('.word-study-body h1').innerText()
  const other = await context.newPage()
  await other.bringToFront()
  await page.bringToFront()
  assert.equal(await page.locator('.word-study-body h1').innerText(), head)
  await page.goBack()
  await page.getByText(`复习 ${count - 2} 个`).waitFor()
  await page.getByRole('button', { name: /只复习/ }).click()
  await answerTask(page, state.cards)
  await page.reload()
  await page.getByText(`复习 ${count - 3} 个`).waitFor()
  assert.deepEqual(state.pageErrors, [])
  // 只复习完：今天的还没完，接着给新词。
  await page.getByRole('button', { name: /只复习/ }).click()
  while (!await page.locator('.word-study-summary').count()) await answerTask(page, state.cards)
  await page.getByText('这一轮背完了').waitFor()
  await shot(page, '这一轮背完了')
  await page.getByRole('button', { name: '学新词' }).click()
  await page.getByText('新词 1/5').waitFor()
  await context.close()
}

/** 减少动态效果：进场和勾都不动，直接在位。 */
async function reducedMotion() {
  const { page, state, context } = await world(it => it.study(3), { ...PHONE, reducedMotion: 'reduce' })
  await begin(page)
  while ((await readTask(page, state.cards)).ask !== 'choice') await answerTask(page, state.cards)
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.word-study-body')).animationName), 'none')
  await page.locator('.eqb-choice').nth((await readTask(page, state.cards)).right).click()
  assert.equal(await page.locator('.word-study-tick').evaluate(node => getComputedStyle(node).animationName), 'none')
  await context.close()
}

/** 没传上就走：别的页联网也会补发；两个标签页同时补发，每条只记一次。 */
async function twoTabs() {
  const { student, page, state, context, open } = await world(it => it.study(3))
  const before = student.logs()
  const count = student.session().reviews.length
  const second = await open()
  await second.goto(`${site.origin}/check?page=home`)
  await second.locator('#home').waitFor()
  await begin(page)
  state.mode = 'offline'
  for (let i = 0; i < 4; i += 1) await answerTask(page, state.cards, { right: i !== 1 })
  // 接口好了、作答还没传上：答对的不再出，答错的还出。
  state.mode = 'broken'
  await page.getByRole('button', { name: '退出' }).click()
  await page.getByText(`复习 ${count - 3} 个`).waitFor()
  await page.getByText('还有 4 条没传上').waitFor()
  await page.evaluate(() => window.__go('home'))
  await page.locator('#home').waitFor()
  state.mode = 'ok'
  state.slowMs = 150
  await Promise.all([reconnect(page), reconnect(second)])
  await allSent(page)
  await page.waitForTimeout(400)
  // 不查只发一次：机器很忙时另一页晚一点才看到本机已删，会再发一遍，服务器按编号去重。
  assert.equal(new Set(state.posts.flatMap(({ body }) => body.answers?.map(({ clientMutationId }) => clientMutationId) ?? [])).size, 4)
  assert.equal(student.logs(), before + 4, '每条只记一次')
  assert.deepEqual(state.pageErrors, [])
  await context.close()
}

/** 没传上时换了账号：不发到别人名下；原来的人再登录才补发。 */
async function accountSwitch() {
  const { student, page, state, context } = await world(it => it.study(3))
  const before = student.logs()
  await begin(page)
  state.mode = 'offline'
  await answerTask(page, state.cards)
  await page.waitForTimeout(200)
  assert.equal(await pending(page), 1)
  // 别的标签页换了人，这一页还不知道：服务器拒收，留着。
  state.mode = 'ok'
  state.user = 'u2'
  const refused = page.waitForResponse(response => response.url().endsWith('/answers') && response.status() === 409)
  await reconnect(page)
  await refused
  assert.equal(await pending(page), 1)
  // 这一页刷新后是新的人：上一个人的不发。
  const posts = state.posts.length
  await page.reload()
  await page.getByRole('button', { name: '开始背' }).waitFor()
  await reconnect(page)
  await page.waitForTimeout(300)
  assert.equal(state.posts.length, posts)
  assert.equal(await page.getByText('没传上').count(), 0)
  state.user = 'u1'
  await page.reload()
  await allSent(page)
  assert.equal(student.logs(), before + 1)
  await context.close()
}

/** 正式构建里量一遍：底栏的键不撑满电脑，进度条和题同宽，键在栏里不出界。 */
async function builtPage() {
  const built = await serveBuild('word-study-build')
  try {
    for (const size of [SIZES[0], SIZES[3]]) {
      const student = createStudent()
      students.push(student)
      student.study(2)
      const wide = size[0] > 1000
      const { open, state, context } = await connect(browser, student, wide ? DESKTOP : PHONE)
      const page = await open()
      await page.goto(`${built.origin}/?view=word-review`)
      await page.locator('.word-study-home:not([aria-hidden])').waitFor()
      const name = `正式构建 ${size.join('x')}`
      await fits(page, `${name} 首页`)
      await shot(page, `${name}-首页`)
      await begin(page)
      for (let step = 0; await studying(page) && !await page.locator('.word-study-summary').count(); step += 1) {
        if (step < 12) {
          await readTask(page, state.cards)
          const box = await page.evaluate(() => {
            const of = selector => { const rect = document.querySelector(selector)?.getBoundingClientRect(); return rect && { left: rect.left, width: rect.width, height: rect.height } }
            return { track: of('.word-study > .unit-track'), body: of('.word-study-body'), bar: of('.word-study-bar'), key: of('.word-study-bar .eqb-button[data-size="pill"]') }
          })
          assert.ok(Math.abs(box.track.width - (wide ? box.body.width : size[0])) < 1 || box.track.width < box.body.width, `${name} 进度条比题宽：${JSON.stringify(box)}`)
          if (box.key) assert.ok(box.key.width <= box.body.width && box.key.height <= 60 && box.bar.height < 100, `${name} 底栏的键撑大了：${JSON.stringify(box)}`)
          await fits(page, `${name} 第 ${step + 1} 题`)
          await shot(page, `${name}-${step + 1}`)
        }
        await answerTask(page, state.cards)
      }
      await page.getByText('今天背完了').waitFor()
      await page.locator('.word-study-tomorrow').getByText('明天大约').waitFor()
      await shot(page, `${name}-背完了`)
      assert.deepEqual(state.pageErrors, [])
      await context.close()
    }
  } finally {
    await built.close()
  }
}

let failed = false
try {
  // 先开一页让 Vite 把模块转好，后面几项同时跑才不互相等。
  await (await world()).context.close()
  const runs = { builtPage, wholeSession, undo, offline, keyboard, comeBack, settings, leaveAndReturn, reducedMotion, twoTabs, accountSwitch, ...Object.fromEntries(SIZES.map(size => [`awkward ${size.join('x')}`, () => awkward(size)])) }
  const only = process.env.ONLY?.split(',')
  const picked = Object.entries(runs).filter(([name]) => !only || only.some(item => name.startsWith(item)))
  // 最多 4 项同时跑：全开一起跑，机器忙时会等超时。
  const results = []
  let next = 0
  // 构建占满这个进程，开发服务器跟着不应声：先自己跑完，再放别的。
  if (picked[0]?.[0] === 'builtPage') results[next++] = (await Promise.allSettled([builtPage()]))[0]
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < picked.length) {
      const index = next++
      results[index] = (await Promise.allSettled([picked[index][1]()]))[0]
    }
  }))
  results.forEach((result, index) => {
    if (result.status === 'fulfilled') return
    failed = true
    console.error(`FAIL ${picked[index][0]}`, result.reason)
  })
  if (failed) for (const page of browser.contexts().flatMap(context => context.pages())) {
    console.error(`还开着：${await page.locator('body').innerText({ timeout: 2000 }).catch(String)}`)
  }
  if (!failed) console.log('word study page checks passed')
} finally {
  await browser.close()
  await site.close()
  for (const student of students) student.close()
}
process.exit(failed ? 1 : 0)
