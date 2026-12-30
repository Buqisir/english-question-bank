#!/usr/bin/env node
// 獭獭词典出现索引（otter.sqlite）。防住的错误：
// - 出现位置口径（句序从 1、句内 code point 偏移）和现有 lookup 不一致，跳回卷子落错词；
// - 软发布卷的句子和计数漏给公开用户；答案派生的行（语法填空答案、正确选项）漏给看不到答案的人；
// - 重建索引丢掉判义结果，或判义结果套到改过的句子上；
// - 一处歧义词形的多个候选被重复计数；撤卷后计数不减；
// - 发布（软发布、Owner 发布）后服务器对账没有把卷建进索引，或可见范围没跟着变。
import './lib/reviewTestLockRoot.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { forbidMainThreadOtterWrites, openOtterIndex, emptyOtterIndex, OTTER_STATS_VERSION, planSenseMisfits } from '../server/paper-dictionary/otterIndex.mjs'
import { buildPaperIndex, createIndexMatcher, createIndexMatcherSteps, matchKeysFor, changedMatchKeys, groupTypeOf, indexPaper, indexPaperSliced, matcherVersionFor, paperIndexMeta, paperYearOf, readMatchEntries, readMatchEntriesAsync, sentenceTextSha } from '../server/paper-dictionary/otterIndexer.mjs'
import { NOT_POSSESSIVE, nounPossessiveBase } from '../shared/paper-dictionary/nounPossessive.mjs'
import { blocksOf, fold, matcher, phraseChecker, phraseWinners, tokens } from '../server/paper-dictionary/otterMatch.mjs'
import { CONTEXT_CLASS_NAMES, contextFits } from '../server/paper-dictionary/phraseSlots.mjs'
import { hashPhraseBlock, locatePhraseOccurrence, normalizePhraseText } from '../shared/paper-dictionary/phraseOccurrence.mjs'
import { createHash } from 'node:crypto'
import { createOtterIndexService } from '../server/paper-dictionary/otterService.mjs'
import { createOtterWriter } from '../server/paper-dictionary/otterWriter.mjs'
import { REHOMED_BEFORE_RECORD } from '../server/paper-dictionary/senseMoves.mjs'
import { hasManyBlanks, isBlankPrompt, isCutAtTitle, isErrorCorrectionGroup, isHalfSentence, isInsideName, isReadableSentence, LEADING_MARK, leadingBlankLength, readableExamples, startsMidSentence } from '../server/paper-dictionary/exampleRules.mjs'
import { openOtterDictionary, readOtterOccurrence } from '../server/paper-dictionary/otter.mjs'
import { exampleOf, poorExampleSenses } from './paper-dictionary/otter-index/better-examples.mjs'
import { isVerbFormOfNoun, pickExamples } from './paper-dictionary/otter-index/missing-examples.mjs'
import { readSenseSkipList } from '../server/paper-dictionary/senseSkipList.mjs'
import { buildFormBases, formCounts, formSnapshotFrom, formSnapshotPath, readFormBases } from '../server/paper-dictionary/formBases.mjs'
import { shortPaperTitle } from '../shared/paper-title/shortPaperTitle.mjs'
import { createPaperDictionaryRuntime } from '../server/paper-dictionary/runtime.mjs'
import { createEntryRedirects } from '../server/paper-dictionary/entryRedirects.mjs'
import { healthConditions } from '../server/observability.mjs'
import { createOtterReads } from '../server/paper-dictionary/otterReads.mjs'
import { createInsightsWorkerClient, shareInsightsClient } from '../server/paper-dictionary/otterInsightsClient.mjs'

{
  // Entry files are named after headwords (w-in-secret.json), so the repo's secret-file ignore rules must not hide
  // them: an ignored entry file silently never reaches main (w:in-secret was missing for that reason).
  const repo = path.resolve(import.meta.dirname, '..')
  for (const name of ['w-in-secret.json', 'w-secret-sauce.json', 'w-Secret.json', 'w-api-key.json', 'w-API_KEY.json']) {
    let ignored = true
    try { execFileSync('git', ['check-ignore', '-q', '--no-index', `server/paper-dictionary/otter-data/entries/${name}`], { cwd: repo, stdio: 'pipe' }) } catch (error) {
      if (error.status !== 1) throw error
      ignored = false
    }
    assert(!ignored, `.gitignore hides dictionary entry ${name}`)
  }
  const hidden = execFileSync('git', ['ls-files', '--others', '--ignored', '--exclude-standard', '--', 'server/paper-dictionary/otter-data/entries/*.json'],
    { cwd: repo, encoding: 'utf8' }).trim()
  assert.equal(hidden, '', `ignored files under otter-data: ${hidden}`)
}

{
  // Textbook bold words (textbookLists) are indexed like curriculum words; other unlisted words only serve lookup.
  const listed = new Map([
    ['w:beg', { entryId: 'w:beg', kind: 'word', headword: 'beg', variants: [], forms: [{ form: 'begged', tags: [] }],
      lists: [], textbookLists: ['pep-2019'], pattern: null, version: 1 }],
    ['w:saw', { entryId: 'w:saw', kind: 'word', headword: 'saw', variants: [], forms: [], lists: [], pattern: null, version: 1 }],
  ])
  const paper = { paperId: 'paper-mock-textbook', groups: [{ groupId: 'group:paper-mock-textbook:reading-a',
    passage: { paragraphs: [{ paragraphId: 'p1', text: 'She begged him to stay, and he saw her cry.' }] } }] }
  const [block] = Object.values(blocksOf(paper))
  assert.deepEqual(matcher(listed)(paper.paperId, block).map(row => [row.entryId, row.surface]), [['w:beg', 'begged']])
  const unlisted = new Map([...listed].map(([id, entry]) => [id, { ...entry, textbookLists: [] }]))
  unlisted.sharedForms = listed.sharedForms = {}
  assert.notEqual(matcherVersionFor(listed), matcherVersionFor(unlisted), 'textbook marks change the matcher version')
  const real = readMatchEntries(path.resolve(import.meta.dirname, '..'))
  assert.deepEqual(real.get('w:framework')?.textbookLists, ['pep-2019'], 'readMatchEntries carries textbookLists')
  // 课标只收了派生词的词根（curriculumRoot）也进索引（BUB-518，Owner 12-16）。
  const root = new Map([['w:contribute', { ...listed.get('w:saw'), entryId: 'w:contribute', headword: 'contribute',
    forms: [{ form: 'contributed', tags: ['past'] }], curriculumRoot: true }]])
  root.sharedForms = {}
  const rootPaper = { paperId: 'paper-mock-root', groups: [{ groupId: 'group:paper-mock-root:reading-a',
    passage: { paragraphs: [{ paragraphId: 'p1', text: 'Everyone contributed to the project.' }] } }] }
  assert.deepEqual(matcher(root)(rootPaper.paperId, Object.values(blocksOf(rootPaper))[0]).map(row => [row.entryId, row.surface]),
    [['w:contribute', 'contributed']])
  assert.equal(real.get('w:contribute')?.curriculumRoot, true, 'readMatchEntries carries curriculumRoot')
  {
    // 名词所有格归到去尾后的词，位置只盖名词；缩写和代词不去尾；词典里有的整词（o'clock）先认。
    const match = createIndexMatcher(real)
    const run = raw => match('paper-x', { raw, groupId: 'group:x:reading-a', kind: 'paragraph', id: 'p1', hash: hashPhraseBlock(raw) })
    const wordsIn = raw => run(raw).filter(row => !match.phraseIds.has(row.entryId)).map(row => `${row.entryId}=${row.surface}`)
    for (const [raw, expected] of [
      ["the author's view", 'w:author=author'], ['the author’s view', 'w:author=author'], ["both students' books", 'w:student=students'],
      ['the STUDENTS’ books', 'w:student=STUDENTS'], ["the children's room", 'w:child=children'], ["others' needs", 'w:other=others'],
      ["It is the man's.", 'w:man=man'], ["He said 'teachers'.", 'w:teacher=teachers'], ["at six o'clock", "w:o'clock=o'clock"],
    ]) assert(wordsIn(raw).includes(expected), `${raw} -> ${expected}, got ${wordsIn(raw)}`)
    for (const [raw, id] of [["It's late.", 'w:it'], ["Let's go.", 'w:let'], ['That’s all.', 'w:that'], ["Who's there?", 'w:who'], ["There's one.", 'w:there'],
      ["one's way", 'w:one'], ["Here's Tom.", 'w:here'], ["She's here.", 'w:she'], ["Everyone's here.", 'w:everyone']]) {
      assert(!wordsIn(raw).some(row => row.startsWith(`${id}=`)), `${raw} is a contraction or a pronoun, got ${wordsIn(raw)}`)
    }
    const author = run("I like the author's view.").find(row => row.entryId === 'w:author')
    assert.deepEqual([author.sentence, author.sentenceStart, author.start, author.end], [1, 0, 11, 17], 'the span covers the noun only')
    assert(run("the author's view").strays.every(row => row.fold !== "author's"), 'a possessive that has an entry is no stray')
    assert(run("Skimmyzz's view").strays.some(row => row.fold === "skimmyzz's"), 'one without an entry stays a stray as written')
    const skipList = JSON.parse(readFileSync(path.resolve(import.meta.dirname, 'paper-dictionary/sense-judge/agent-skip-entries.json'), 'utf8'))
    assert.deepEqual(skipList.groups.flatMap(group => group.entryIds).map(id => id.slice(2)).filter(word => !NOT_POSSESSIVE.has(word)), [],
      'every function word of the skip list is kept out of possessives')
    assert.deepEqual(["author's", 'authors’', "it's", "James'", "o'clock", "don't", "mother-in-law's", '', null].map(nounPossessiveBase),
      ['author', 'authors', null, 'James', null, null, 'mother-in-law', null, null])
  }
  {
    // A phrase with a one's slot or an object in the middle also matches its first word's inflected forms (from the
    // verb entry's own forms); phrases without a slot are not expanded (all sorts of is not sort of, seen you is not see you).
    const match = createIndexMatcher(real)
    const phrasesIn = raw => match('paper-x', { raw, groupId: 'group:x:reading-a', kind: 'paragraph', id: 'p1', hash: hashPhraseBlock(raw) })
      .filter(row => match.phraseIds.has(row.entryId)).map(row => `${row.entryId}=${row.surface}`)
    assert(phrasesIn('He shook his head, and the poster caught her eye.').includes('w:shake-ones-head=shook his head'))
    assert(phrasesIn('He shook his head, and the poster caught her eye.').includes('w:catch-ones-eye=caught her eye'))
    assert(phrasesIn('She has made up her mind.').includes('w:make-up-ones-mind=made up her mind'))
    assert(!phrasesIn('We read all sorts of books.').includes('w:sort-of=sorts of'))
    assert(!phrasesIn("I haven't seen you for ages.").includes('w:see-you=seen you'))
    // BUB-509：夹宾语的动词变形、护栏、名词所有格、省略号旁断句。每条是一类，不是一个词。
    for (const [raw, row] of [
      // BUB-715：否定、倒装、副词隔开的 be 短语
      ["Aren't you supposed to be at school?", "w:be-supposed-to=Aren't you supposed to"],
      ["You're not supposed to run here.", "w:be-supposed-to=You're not supposed to"],
      ['Where are new school helpers supposed to wait?', 'w:be-supposed-to=are new school helpers supposed to'],
      ["We weren't able to swim.", "w:be-able-to=weren't able to"],
      ['It is a fish known locally as the king.', 'w:be-known-as=known locally as'],
      ['The Reds, as these players are known, won.', 'w:be-known-as=as these players are known'],
      // 动词和小品词之间夹宾格代词
      ['Please hurry him up.', 'w:hurry-up=hurry him up'],
      ['I will check you in now.', 'w:check-in=check you in'],
      ['The noise kept us up all night.', 'w:keep-up=kept us up'],
      // 超过三个词的宾语
      ['Take the size of the room into account.', 'w:take-into-account=Take the size of the room into account'],
      ['She took the rest of the day off.', 'w:take-off=took the rest of the day off'],
      // 括号里的中文注释不算词；注释后面的短语照认
      ['He turned the medal (奖牌) over to me.', 'w:turn-sth-over-to-sb=turned the medal (奖牌) over to'],
      ['Eat more grain (谷物) such as rice.', 'w:such-as=such as'],
      // 差多少
      ['The train was running ten minutes late.', 'w:run-late=running ten minutes late'],
      ['We fell 1,500 steps short.', 'w:fall-short=fell 1,500 steps short'],
      // 句末的宾语是空，或带引号
      ['It is hard when it comes to __44__.', 'w:when-it-comes-to-sth=when it comes to'],
      ['He boiled it down to “hard work”.', 'w:boil-down-to=boiled it down to'],
      // 主语和动词之间隔着副词
      ['That pretty well sums up my day.', 'w:sum-up=sums up'],
      ['You better go home.', 'w:had-better=You better'],
      ['Please take your seats.', 'w:take-a-seat=take your seats'],
      ['They light up. Parts of the city’s network light up at night.', 'w:light-up=light up'],
      // 新词条和补的写法
      ["I'm not myself today.", "w:be-yourself=I'm not myself"],
      ['We will see the job through to the end.', 'w:see-through=see the job through'],
      ['She learned the poem off by heart.', 'w:by-heart=off by heart'],
      ['When he came to, the room was dark.', 'w:come-to=came to'],
      ['Take our school for example.', 'w:take-for-example=Take our school for example'],
      ['I took my seat.', 'w:take-a-seat=took my seat'],
      ['Take, for example, our school.', 'w:take-for-example=Take, for example'],
      ["Don't worry, I've got your back.", 'w:have-sbs-back=got your back'],
      ['Please take out your front door key.', 'w:take-out=take out'],
      ['They took over the phone lines.', 'w:take-over=took over'],
      ['Hurry him up a bit.', 'w:hurry-up=Hurry him up'],
      ['Here is to our team!', 'w:heres-to=Here is to'],
      ['It is high time we left.', 'w:high-time=high time'],
      ['He identified with the hero.', 'w:identify-with-sb=identified with'],
      // 夹宾语时首词变形
      ['Their sons woke their mother up.', 'w:wake-sb-up=woke their mother up'],
      ['They boiled the data down to a shape.', 'w:boil-down-to=boiled the data down to'],
      ['He got things wrong.', 'w:get-sth-wrong=got things wrong'],
      ['They kept the animals in check.', 'w:keep-sth-in-check=kept the animals in check'],
      ['It instantly takes me back to my childhood.', 'w:take-back=takes me back'],
      ['I am putting them back together.', 'w:put-together=putting them back together'],
      // 护栏要留住的原形
      ['Please hand it in.', 'w:hand-in=hand it in'],
      ['He handed it in yesterday.', 'w:hand-in=handed it in'],
      ['Key the number in and wait.', 'w:key-sth-in=Key the number in'],
      ['When I picked Adam up, she sank down.', 'w:pick-up=picked Adam up'],
      ['It took drivers’ eyes off the road.', 'w:take-off=took drivers’ eyes off'],
      ['He put his coat on.', 'w:put-on=put his coat on'],
      ['It was fine until I put it on this morning.', 'w:put-on=put it on'],
      ['They are putting it down to the weather.', 'w:put-down=putting it down'],
      ['We set the tent back up.', 'w:set-up=set the tent back up'],
      ['Please wake her back up.', 'w:wake-sb-up=wake her back up'],
      ['Write the number down that he gave you.', 'w:write-down=Write the number down'],
      ['Turn the volume down to a whisper.', 'w:turn-sth-down=Turn the volume down'],
      ['Break the task down to its basic steps.', 'w:break-down=Break the task down'],
      ['Please write it down the way you heard it.', 'w:write-down=write it down'],
      ['Please wake me up this Friday.', 'w:wake-sb-up=wake me up'],
      ['You can pick him up that Sunday.', 'w:pick-up=pick him up'],
      ['He made his decision out of fear.', 'w:make-a-decision=made his decision'],
      ['She picked him up the next morning.', 'w:pick-up=picked him up'],
      ['He often takes days off.', 'w:take-off=takes days off'],
      ['I wanted to take some of that back.', 'w:take-back=take some of that back'],
      ['You put words and pictures together.', 'w:put-together=put words and pictures together'],
      ['The mechanic put the car body together.', 'w:put-together=put the car body together'],
      ['Mum threw the old clothes out.', 'w:throw-out=threw the old clothes out'],
      ['He was buried in books about earth science.', 'w:be-buried-in=was buried in'],
      ['Do you prefer to study with a group or by yourself?', 'w:by-oneself=by yourself'],
      ['You can work in pairs or by yourself.', 'w:by-oneself=by yourself'],
      ['The law opens the door for women to vote.', 'w:open-the-door=opens the door'],
      ['What should I do with my old family photos?', 'w:do-with-sth=do with'],
      ['I had let myself and Nick down.', 'w:let-sb-down=let myself and Nick down'],
      // 名词所有格，前面可以还有限定词
      ['He shook Adam’s hand last.', 'w:shake-ones-hand=shook Adam’s hand'],
      ['Few things strike fear into a child’s heart like failing.', 'w:strike-fear-into-ones-heart=strike fear into a child’s heart'],
      ['Now they put their stamp on it.', 'w:put-ones-stamp-on-sth=put their stamp on'],
      // 固定短语的动词变形（pattern.inflects），oneself 换成各人称
      ['Maya shook off the umbrella.', 'w:shake-off=shook off'],
      ['I got along with them.', 'w:get-along-with=got along with'],
      ['We were really enjoying ourselves.', 'w:enjoy-oneself=enjoying ourselves'],
      ['The king falls in love with her.', 'w:fall-in-love-with-sb=falls in love with'],
      // 动词和固定名词之间夹修饰词（pattern.modifiers）
      ['It plays an increasingly important role in communication.', 'w:play-a-role=plays an increasingly important role'],
      ['What Skimmy had said made a lot of sense.', 'w:make-sense=made a lot of sense'],
      ['Take a 5-minute break.', 'w:take-a-break=Take a 5-minute break'],
      ['They make better decisions.', 'w:make-a-decision=make better decisions'],
      ['It made no difference to her.', 'w:make-a-difference=made no difference'],
      ['Such facts make the difference.', 'w:make-the-difference=make the difference'],
      ['The sites are taken good care of.', 'w:take-care-of=taken good care of'],
      ['I want to take an active part in it.', 'w:take-part-in=take an active part in'],
      ['We took a long walk down the river.', 'w:take-a-walk=took a long walk'],
      ['He was going on to do a course.', 'w:go-on-to-do=going on to'],
      // BUB-568：并列的宾语整个是一个宾语
      ['Taking Saturday and Sunday off helps me.', 'w:take-off=Taking Saturday and Sunday off'],
      ['I kept letting my team, coach and fans down.', 'w:let-sb-down=letting my team, coach and fans down'],
      ['I thanked them and brought Adam and Brandy back to our house.', 'w:bring-sth-back=brought Adam and Brandy back'],
      ['She takes the child’s perspective and past history into consideration.', 'w:take-sth-into-consideration=takes the child’s perspective and past history into consideration'],
      // be 和后面的词之间有一个副词；am、is、are 也算 be 的变形
      ['It is also home to rare birds.', 'w:be-home-to=is also home to'],
      ['They were never able to do it.', 'w:be-able-to=were never able to'],
      // 省掉 be 的后置定语，单独的 couple of
      ['A trend known as slow living is spreading.', 'w:be-known-as=known as'],
      ['Shanghai, known for its towers, is busy.', 'w:be-known-for=known for'],
      ['The park, home to rare birds, is closed.', 'w:be-home-to=home to'],
      ['It took off in the past couple of years.', 'w:a-couple-of=couple of'],
      // 字面也说得通的复合词按句子里说的事分（BUB-596）
      ['To most users an AI model is a black box.', 'w:black-box=black box'],
      ['They each wrote their first name on a card.', 'w:first-name=first name'],
      // 双宾语、写死的人称、名词合成词的复数
      ['We paid him a visit.', 'w:pay-a-visit=paid him a visit'],
      ['They take full advantage of it.', 'w:take-advantage-of=take full advantage of'],
      ['Tourists took their time there.', 'w:take-your-time=took their time'],
      ['He had bitten off more than he could chew.', 'w:bite-off-more-than-one-can-chew=bitten off more than he could chew'],
      ['A tax on soft drinks came in.', 'w:soft-drink=soft drinks'],
      // 几个可换的词（pattern.swaps），中间照样夹冠词、修饰词
      ['It places an enormous strain upon our earth.', 'w:put-pressure-on=places an enormous strain upon'],
      ['It places an enormous demand upon our earth.', 'w:make-demands-on=places an enormous demand upon'],
      ['The job makes great demands on her time.', 'w:make-demands-on=makes great demands on'],
      ['The teacher stepped in a few seconds later.', 'w:step-in=stepped in'],
      ['It puts the burden on creators.', 'w:put-pressure-on=puts the burden on'],
      ['Heat exerts pressure on the wall.', 'w:put-pressure-on=exerts pressure on'],
      ['We lay great emphasis on reading.', 'w:put-emphasis-on=lay great emphasis on'],
      ['They place greater importance on money.', 'w:put-emphasis-on=place greater importance on'],
      ['It can narrow the urban-rural gap.', 'w:bridge-the-gap=narrow the urban-rural gap'],
      ['Talking helps bridge such gaps.', 'w:bridge-the-gap=bridge such gaps'],
      ['They are filling historical gaps.', 'w:fill-the-gap=filling historical gaps'],
      // 前后文条件留住的用法
      ['I kind of like it.', 'w:kind-of=kind of'],
      ['For all his money, he is sad.', 'w:for-all=For all'],
      ['Oh, I see.', 'w:i-see=I see'],
      ['She came to love the city.', 'w:come-to-do-sth=came to'],
      ['When you turn to a friend for help, listen.', 'w:turn-to-sb-sth=turn to'],
      ['He can’t manage on his own anymore.', 'w:on-ones-own=on his own'],
      ['I used to live here.', 'w:used-to=used to'],
      ['I will make it to the top.', 'w:make-it=make it'],
      ['It is mostly to do with safety.', 'w:have-to-do-with-sth=to do with'],
      ['We have a reservation in the name of Mr. Smith.', 'w:in-the-name-of=in the name of'],
      ['She can’t make it herself, so I am going.', 'w:make-it=make it'],
      ['He wouldn’t make it more than two weeks.', 'w:make-it=make it'],
      ['She views it as sort of a win-win.', 'w:sort-of=sort of'],
      ['He told me to forget it.', 'w:forget-it=forget it'],
      ['If they could go on taking it, so could I.', 'w:take-it=taking it'],
      ['In 1993, just about three-quarters of homes had it.', 'w:just-about=just about'],
      ['I tell you what we can do.', 'w:tell-you-what=tell you what'],
      ['I see your point.', 'w:i-see=I see'],
      ['Now I see why he left.', 'w:i-see=I see'],
      ['I think I see what you mean.', 'w:i-see=I see'],
      ['Aid programs close gaps in health care.', 'w:bridge-the-gap=close gaps'],
      ['How can cities narrow such gaps?', 'w:bridge-the-gap=narrow such gaps'],
      ['She put pressure on him with her words.', 'w:put-pressure-on=put pressure on'],
      ['Students turn in their homework every Friday.', 'w:turn-sth-in=turn in'],
      ['Did Tom turn it in?', 'w:turn-sth-in=turn it in'],
      ['Managers answer to the board.', 'w:answer-to-sb=answer to'],
      ['If the town is to survive, the centre must move.', 'w:be-to=is to'],
      ['Let’s turn it in now.', 'w:turn-sth-in=turn it in'],
      ['A new family moved in the next day.', 'w:move-in=moved in'],
      ['They moved in a week later.', 'w:move-in=moved in'],
      ['Our neighbours moved in a few months ago.', 'w:move-in=moved in'],
      ['We must narrow the gap between rich and poor.', 'w:bridge-the-gap=narrow the gap'],
      ['They hope to narrow gaps in learning.', 'w:bridge-the-gap=narrow gaps'],
      ['We narrow the gap year by year.', 'w:bridge-the-gap=narrow the gap'],
      ['I see what you mean.', 'w:i-see=I see'],
      ['Go to a place that calls to you.', 'w:call-to=calls to'],
      // BUB-600：只写在 alternatives 里的变形
      ['A man held on to the rail.', 'w:hold-on=held on'],
      ['The police pulled him over and he pulls over.', 'w:pull-over=pulls over'],
      ['The clouds rolled over.', 'w:roll-over=rolled over'],
      // 缩写、倒装
      ['We’re supposed to wait.', 'w:be-supposed-to=We’re supposed to'],
      ['How are we supposed to work?', 'w:be-supposed-to=are we supposed to'],
      ['When was Mike supposed to send it?', 'w:be-supposed-to=was Mike supposed to'],
      ['We’d better go.', 'w:had-better=We’d better'],
      ['Would you like to come?', 'w:would-like=Would you like'],
      ['It’s time to go home.', 'w:it-is-time-to-do=It’s time to'],
      // 换人称、复数、own
      ['We can’t make up our minds.', 'w:make-up-ones-mind=make up our minds'],
      ['He must make up his own mind.', 'w:make-up-ones-mind=make up his own mind'],
      // 短语里面的动词换时态
      ['When it came to food, he was picky.', 'w:when-it-comes-to-sth=When it came to'],
      // 新标的夹宾语
      ['He signed me up for it.', 'w:sign-up=signed me up'],
      ['Please switch it off.', 'w:switch-off=switch it off'],
      ['They cancel each other out.', 'w:cancel-out=cancel each other out'],
      ['He was kicked out of the club.', 'w:kick-sb-out=kicked out'],
      ['It brings us closer together.', 'w:bring-together=brings us closer together'],
      ['It turned out that he was right.', 'w:it-turns-out=It turned out that'],
      ['That competition opened many doors.', 'w:open-the-door=opened many doors'],
      // 完形选项里只有短语本身；夹着 each other 的；动词没有单词词形的
      ['grew on', 'w:grow-on=grew on'],
      ['locks onto', 'w:lock-onto=locks onto'],
      ['He singled me out.', 'w:single-out=singled me out'],
      ['She prided herself on it.', 'w:pride-oneself-on-sth=prided herself on'],
      ['It sets us apart from others.', 'w:set-sb-sth-apart=sets us apart'],
      ['He stopped talking at once.', 'w:at-once=at once'],
      ['Look it up.', 'w:look-up=Look it up'],
      ['The job was tiring but it did the job.', 'w:do-the-job=did the job'],
      ['Count me in!', 'w:count-in=Count me in'],
      ['Sheep feed on the grass.', 'w:feed-on=feed on'],
      ['Beetles feed on trees.', 'w:feed-on=feed on'],
      ['They live on the land.', 'w:live-on=live on'],
      ['They are taking shoes off.', 'w:take-off=taking shoes off'],
      ['They sent men out to search.', 'w:send-out=sent men out'],
      ['They called her back on Monday.', 'w:call-back=called her back'],
      ['I need to run by the store.', 'w:run-by=run by'],
      ['He looks on the school as his home.', 'w:look-on=looks on'],
      ['She took on a building project.', 'w:take-on=took on'],
      ['He broke into a shop and stole nuts.', 'w:break-into=broke into'],
      ["Let's toy with this idea.", 'w:toy-with=toy with'],
      ['They carry Chinese culture forward.', 'w:carry-forward=carry Chinese culture forward'],
      ['He works on the farm project.', 'w:work-on-sth=works on'],
      ['The answer may lie in the field of history.', 'w:lie-in=lie in'],
      ['The new law builds on the work of others.', 'w:build-on=builds on'],
      ['The thieves broke into the house.', 'w:break-into=broke into'],
      // BUB-600 新词条
      ['The map goes far beyond that.', 'w:go-beyond=goes far beyond'],
      ['They arrived at a decision.', 'w:arrive-at=arrived at'],
      ['Your bag is in the way.', 'w:be-in-the-way=is in the way'],
      ['It dawned on me that she was right.', 'w:dawn-on=dawned on'],
      ['You said you’re on a diet.', 'w:go-on-a-diet=on a diet'],
      ['We got off to a very slow start.', 'w:get-off-to-a-start=got off to a very slow start'],
      ['You’ve got this!', 'w:you-got-this=You’ve got this'],
      ['I couldn’t let it go.', 'w:let-go=let it go'],
      ['We have been through a lot.', 'w:go-through=been through'],
      ['More than 300 people came.', 'w:more-than=More than'],
      ['He has yet to finish.', 'w:have-yet-to=has yet to'],
      ['The plan was set back by the rain.', 'w:set-back=set back'],
      ['Please call him in.', 'w:call-in=call him in'],
      // 省略号、引号旁边断句
      ['I wished... But Grandpa was counting on me.', 'w:count-on=counting on'],
      ['He smiled.“We made it,” he said.', 'w:make-it=made it'],
      // BUB-611：三条「碰巧挨着」的规则不能伤到的真短语，和补的写法、新词条
      ['Did the manager step in?', 'w:step-in=step in'],
      ['The people look after each other.', 'w:look-after=look after'],
      ['The final results came in late last night.', 'w:come-in=came in'],
      ['How does the plan result in success?', 'w:result-in=result in'],
      ['Her birthday falls on Sunday.', 'w:fall-on=falls on'],
      ['He fell into the river.', 'w:fall-into=fell into'],
      ['She went into the store.', 'w:go-into=went into'],
      ['The rock fell down the hill.', 'w:fall-down=fell down'],
      ['He can’t manage on his own anymore.', 'w:on-ones-own=on his own'],
      ['The village used to be quiet.', 'w:used-to=used to'],
      ['Tears were running down his face.', 'w:run-down=running down'],
      ['I could barely get my message across.', 'w:get-across=get my message across'],
      ['Little attention has been paid to the idea.', 'w:pay-attention=attention has been paid'],
      ['They looked down upon him.', 'w:look-down-on=looked down upon'],
      ['She got wind of it and I caught wind of the plan.', 'w:get-wind-of-sth=caught wind of'],
      ['Please get to the point.', 'w:to-the-point=to the point'],
      ['Some people love mornings, others not so much.', 'w:not-so-much=not so much'],
      ['The police look for clues.', 'w:look-for=look for'],
      ['The young look for jobs in big cities.', 'w:look-for=look for'],
      ['The couple work out every morning.', 'w:work-out=work out'],
      ['The problem our team deal with is huge.', 'w:deal-with=deal with'],
      ['The book your readers look for is here.', 'w:look-for=look for'],
      ['Teachers in the city look for ways to help.', 'w:look-for=look for'],
      ['Those who live in a big city look for quiet places.', 'w:look-for=look for'],
      ['Tom and his wife look for a new house.', 'w:look-for=look for'],
      ['Visitors to the city look for cheap food.', 'w:look-for=look for'],
      ['Teenagers who own a phone look for apps.', 'w:look-for=look for'],
      ['My wife and my child look for shells.', 'w:look-for=look for'],
      ['Regular exercise and a balanced diet lead to a longer life.', 'w:lead-to=lead to'],
      ['The unemployed look for work every day.', 'w:look-for=look for'],
      ['The five look for a hotel.', 'w:look-for=look for'],
      ['I would rather my son step in.', 'w:step-in=step in'],
      ['A stranger came in one day and sat down.', 'w:come-in=came in'],
      ['The two boys came in an hour apart.', 'w:come-in=came in'],
      ['The weather got even worse.', 'w:even-worse=even worse'],
      ['Don’t get mad, get even.', 'w:get-even=get even'],
      ['Nothing is on time and on budget.', 'w:on-time=on time'],
      ['They managed to get by despite the hardship.', 'w:get-by=get by'],
      ['She demanded that her brother step in.', 'w:step-in=step in'],
      ['The accident resulted in three days off work.', 'w:result-in=resulted in'],
      ['The results came in two days early.', 'w:come-in=came in'],
      ['Let me in on the secret.', 'w:let-sb-in-on-sth=Let me in on'],
      ['Open the door and let me in.', 'w:let-in=let me in'],
      ['The bus that came in may be late.', 'w:come-in=came in'],
      ['My boss used to shout at us.', 'w:used-to=used to'],
      ['It used to rain here every day.', 'w:used-to=used to'],
      ['Companies have to offer better pay.', 'w:have-to=have to'],
      ['I wish you hadn’t gone.', 'w:i-wish=I wish'],
      ['They barely get by each month.', 'w:get-by=get by'],
      ['The roof fell in last night.', 'w:fall-in=fell in'],
      ['I ran into Tom in the hospital.', 'w:run-into-sth=ran into'],
      ['The difference lies in how hospital staff treat patients.', 'w:lie-in=lies in'],
      ['The company laid off the workers.', 'w:lay-off=laid off'],
      ['The report laid bare the problems.', 'w:lay-bare=laid bare'],
      ['There is still a long way to go.', 'w:a-long-way-to-go=a long way to go'],
      ['We have a long way to go.', 'w:a-long-way-to-go=a long way to go'],
      ['The plastic found its way into the sea.', 'w:find-ones-way=found its way'],
      ['I am finding my own way.', 'w:find-ones-way=finding my own way'],
      ['Oh, speak of the devil, she’s coming.', 'w:speak-of-the-devil=speak of the devil'],
      ['He decided on his own initiative to help.', 'w:on-ones-own-initiative=on his own initiative'],
      ['His music fell out of fashion.', 'w:out-of-fashion=out of fashion'],
      ['As Celie comes into her own, she changes.', 'w:come-into-ones-own=comes into her own'],
      ['She smiled, falling into step beside me.', 'w:fall-into-step=falling into step'],
      ['This is what Finns have to offer the rest of the world.', 'w:have-to-offer=have to offer'],
      ['She enjoyed everything the city had to offer.', 'w:have-to-offer=had to offer'],
      ['You have to offer help.', 'w:have-to=have to'],
      ['The park has much to see and all that it has to offer.', 'w:have-to-offer=has to offer'],
      ['The two go hand in hand.', 'w:hand-in-hand=go hand in hand'],
      ['A good deal of research is done.', 'w:a-good-deal=A good deal'],
      ['He is a good deal older than me.', 'w:a-good-deal=a good deal'],
    ]) assert(phrasesIn(raw).includes(row), `${raw} → ${row}, got ${phrasesIn(raw).join('; ')}`)
    for (const [raw, id] of [
      ['They play a key role in science.', 'w:key-sth-in'],
      ['Her hand was in mine.', 'w:hand-in'],
      ['Her hands got covered in brown rust.', 'w:hand-in'],
      ['This water is pumped down there.', 'w:water-sth-down'],
      ['It happened a while ago and she then flew away.', 'w:while-sth-away'],
      ['It puts stress on their bones.', 'w:put-on'],
      ['Tears streamed down his face.', 'w:tear-down'],
      ['She saw him and rushed off.', 'w:see-sb-off'],
      ['He found a way out.', 'w:find-out'],
      ['She came back holding a black box with a ribbon.', 'w:black-box'],
      ['He went out and called the first name on the list.', 'w:first-name'],
      ['It is just steps away from our house.', 'w:step-away-from'],
      ['By then I had taken a good look at it.', 'w:have-a-look'],
      ['They carry the weight of the world.', 'w:carry-weight'],
      ['It made them the most money.', 'w:make-money'],
      ['It took my breath away.', 'w:take-a-breath'],
      ['It made no difference to her.', 'w:make-the-difference'],
      ['She had to deal with it.', 'w:have-to-do-with-sth'],
      ['It was taking a back seat.', 'w:take-back'],
      ['She took the picture off the wall.', 'w:take-a-picture'],
      ['We took this picture down from the wall.', 'w:take-a-picture'],
      ['Taking responsibility breaks down defensiveness.', 'w:take-a-break'],
      ['Take cable cars up the mountain first.', 'w:take-up'],
      // BUB-568 第二次重建前按类收紧：代词宾语后面是地点短语；名词后面还有名词；空格；字面的「出来」「往上走」「会喜欢」
      ['They wanted to take it up the river.', 'w:take-up'],
      ['He had to bring it up the stairs.', 'w:bring-up'],
      ['Friday was a normal school day.', 'w:normal-school'],
      ['It is about making good __54__.', 'w:make-good'],
      ['The firefighter climbed in and helped her and her cat out.', 'w:help-out'],
      ['We reached the hill and started up.', 'w:start-up'],
      ['Come and try it. You’d like it.', 'w:would-like'],
      ['That is something I’d like.', 'w:would-like'],
      ['She trains and runs with some of the best young athletes.', 'w:run-with'],
      ['The singer stayed on stage until midnight.', 'w:stay-on'],
      ['He turned his back on what he had.', 'w:turn-sth-on'],
      ['We are taking a boat trip down the river.', 'w:take-down'],
      ['I took notes before going on to the next book.', 'w:go-on-to-do'],
      ['It is based on the company’s own evaluation.', 'w:on-ones-own'],
      // BUB-568：and 后面接动词的不是并列宾语
      ['It stayed there for a little while and then flew away.', 'w:while-sth-away'],
      ['The dancer makes the correct turn and continues on.', 'w:turn-sth-on'],
      ['It gives us a sense of worth and moves us away.', 'w:give-away'],
      ['Clear bushes, plant flowers, and set up a feeder.', 'w:clear-up'],
      ['We need help making a video and setting up the desks.', 'w:make-up'],
      ['She got a promotion and moved back.', 'w:get-sth-back'],
      // narrow、close 是形容词；名词不在名单里
      ['The wheel got stuck in a narrow gap.', 'w:bridge-the-gap'],
      ['Mice slip through narrow gaps in the wall.', 'w:bridge-the-gap'],
      ['She put weight on her ankle.', 'w:put-pressure-on'],
      ['He wants to fill a gap year with travel.', 'w:fill-the-gap'],
      // 前后文条件挡住的用法：每条是一类
      ['What kind of music do you like?', 'w:kind-of'],
      ['The museum is fun for all ages.', 'w:for-all'],
      ['I see plastic bottles everywhere.', 'w:i-see'],
      ['He came to the river.', 'w:come-to-do-sth'],
      ['It was my turn to speak.', 'w:turn-to-sb-sth'],
      ['She turned to find him there.', 'w:turn-to-sb-sth'],
      ['The tool is used to cut wood.', 'w:used-to'],
      ['It can be used to cut wood.', 'w:be-used-to'],
      ['The apps make it easy to learn.', 'w:make-it'],
      ['The goal is to help students.', 'w:be-to'],
      ['The best option is to be honest.', 'w:be-to'],
      ['The only choice is to be patient.', 'w:be-to'],
      ['If you are lost, your options are to wait or to call for help.', 'w:be-to'],
      ['She could not bear the thought of leaving.', 'w:think-of'],
      ['We saw a drop in water levels.', 'w:drop-in'],
      ['Do you know the answer?', 'w:you-know'],
      ['He bent down to take a look.', 'w:down-to'],
      ['The apps offer a little boy some help.', 'w:a-little'],
      ['I have known for years.', 'w:be-known-for'],
      ['He came home to an empty house.', 'w:be-home-to'],
      ['They may want to forget it.', 'w:forget-it'],
      ['I didn’t make it more difficult than it is.', 'w:make-it'],
      ['I tell you what we can do.', 'w:i-tell-you'],
      ['Can I see what you bought?', 'w:i-see'],
      ['From the window I see what looks like a red bird.', 'w:i-see'],
      ['Every day I see where the birds sleep.', 'w:i-see'],
      ['I see the kids point at the sky.', 'w:i-see'],
      ['He did not make it himself.', 'w:make-it'],
      ['It didn’t make it more popular that year.', 'w:make-it'],
      ['This is his answer to the problem.', 'w:answer-to-sb'],
      ['Did you see the sharp turn in the road?', 'w:turn-sth-in'],
      ['How did events take a sudden turn in spring?', 'w:turn-sth-in'],
      ['The leaves turn in autumn.', 'w:turn-sth-in'],
      ['The trees moved in the wind all day.', 'w:move-in'],
      ['The clouds moved in the evening sky.', 'w:move-in'],
      ['He stepped in the mud after the rain.', 'w:step-in'],
      ['He stepped in a few puddles.', 'w:step-in'],
      ['She stepped in a puddle before class.', 'w:step-in'],
      ['She filled her gap year by working on a farm.', 'w:fill-the-gap'],
      ['He wants to fill a gap year after school with travel.', 'w:fill-the-gap'],
      ['There were cracks and narrow gaps in the wall.', 'w:bridge-the-gap'],
      ['The change didn’t make it more difficult for a student.', 'w:make-it'],
      ['It doesn’t make it more of a problem.', 'w:make-it'],
      ['He found narrow gaps in the fence.', 'w:bridge-the-gap'],
      ['These narrow gaps let air in.', 'w:bridge-the-gap'],
      ['Birds nest inside narrow gaps.', 'w:bridge-the-gap'],
      ['I turn 18 in May.', 'w:turn-sth-in'],
      ['Possible answers to the problem are below.', 'w:answer-to-sb'],
      ['His life took an unexpected turn in March.', 'w:turn-sth-in'],
      ['Some of that work on the farm is hard.', 'w:work-on-sth'],
      ['That turn to nature helped her.', 'w:turn-to-sb-sth'],
      ['Exams put students under great pressure on test days.', 'w:put-pressure-on'],
      ['Put the stress on the second syllable.', 'w:put-pressure-on'],
      ['It places an enormous demand upon our earth.', 'w:put-pressure-on'],
      ['There is a high demand on weekends.', 'w:make-demands-on'],
      ['The manager puts demand on hold.', 'w:make-demands-on'],
      ['She made her demands on the phone.', 'w:make-demands-on'],
      ['He makes demands on Monday.', 'w:make-demands-on'],
      ['Eat more leafy green vegetables.', 'w:leafy-greens'],
      ['He earns just enough to keep his body and soul together, or to put his body and soul together.', 'w:put-together'],
      ['He throws his arms and legs out as if he were flying.', 'w:throw-out'],
      ['Much of the waste needs to be buried in the ground.', 'w:be-buried-in'],
      ['Goals are set either by others or by ourselves.', 'w:by-oneself'],
      ['She was opening the door to my room.', 'w:open-the-door'],
      ['He was opening the door for the guests.', 'w:open-the-door'],
      ['He opened the door to find a package on the floor.', 'w:open-the-door-to-sth'],
      ['The king was buried in a tomb.', 'w:be-buried-in'],
      ['Think about what to do with your workout partner.', 'w:do-with-sth'],
      ['I tell you what you need to know.', 'w:tell-you-what'],
      ['I see her every day.', 'w:i-see'],
      ['She was carried away in an ambulance.', 'w:be-carried-away'],
      ['She joined the club two years ago.', 'w:join-the-club'],
      ['He was turning in his seat.', 'w:turn-sth-in'],
      ['Computers are something I’m good at.', 'w:im-good'],
      ['Knights moved in an L-shape.', 'w:move-in'],
      ['They have gone on to distinguished universities.', 'w:go-on-to-do'],
      ['It makes the effort worthwhile.', 'w:make-an-effort'],
      ['We had a super fun time.', 'w:have-fun'],
      ['You know that big box of corn?', 'w:you-know'],
      // BUB-715：代词后面的小品词其实是普通介词；倒装的主语不跨分词、不从句中起；take one's place 不是 take place
      ['He pushed it up the hill.', 'w:push-up'],
      ['She put it in the box.', 'w:put-in'],
      ['Join us in what we do.', 'w:join-in'],
      ['Finish it, get it by then.', 'w:get-by'], // noObject
      ['Lay her down gently.', 'w:lie-down'], // noObject
      ['Are you going out for lunch?', 'w:be-out-for'],
      ['These ideas, in turn, are mapped onto goods.', 'w:be-onto-sth'],
      ['She took her place by the door.', 'w:take-place'],
      ['It can make you better understand us.', 'w:had-better'],
      ['Money is provided for your trip.', 'w:provide-for-sb'],
      ['Here, take my seat.', 'w:take-a-seat'], // 让座
      ['The people identified with this illness sleep less.', 'w:identify-with-sb'], // 被确诊
      ['I saw a bird through the trees.', 'w:see-through'],
      ['Blind children can see again through the operation.', 'w:see-through'],
      ['He came to the door.', 'w:come-to'],
      ['The town they came to, Rome, was old.', 'w:come-to'],
      ['We got her back home.', 'w:have-sbs-back'], // 接她回来
      ['We finally got her back.', 'w:have-sbs-back'],
      ['It is great to have her back here.', 'w:have-sbs-back'],
      ['Have your back checked by a doctor.', 'w:have-sbs-back'],
      ['Our goal here is to learn.', 'w:heres-to'],
      ['Break it in two.', 'w:break-in'],
      ['Push it up a hill.', 'w:push-up'],
      ['We work in groups and we better understand each other.', 'w:had-better'],
      ['She had a ball in her hand.', 'w:have-a-ball'],
      ['First off the bus was Tom.', 'w:first-off'],
      ['He has high time pressure.', 'w:high-time'],
      ['He went some way to the shop.', 'w:go-some-way-towards'],
      ['The world over there is big.', 'w:the-world-over'],
      ['He knocked the keys out of my hand.', 'w:knock-out'],
      ['The test was marked out of 100.', 'w:mark-out'],
      ['They plan a day out.', 'w:plan-out'],
      ['They took notes for example.', 'w:take-for-example'],
      ['The steps we take, for example, seem small.', 'w:take-for-example'],
      ['Order food and take cards over the phone.', 'w:take-over'],
      ['It is late, so it makes sense that we stop.', 'w:so-that'],
      ['It came to nothing.', 'w:come-to'],
      ['I am not myself a doctor.', 'w:be-yourself'],
      // BUB-600：末词是普通介词的不放开；放开的几类误配各一条
      ['The show was held in April.', 'w:hold-in'], // 不放开（registeredOnly）
      ['The meeting was held on Monday.', 'w:hold-on'], // 前后文
      ['There are seven colors in a rainbow.', 'w:color-in'], // 首词是名词
      ['He draws branches out for each topic.', 'w:branch-out'],
      ['She has a big smile on her face.', 'w:smile-on'],
      ['Let it dig in.', 'w:let-in'], // 宾语后面还有动词
      ['The person serving me looked up.', 'w:serve-up'],
      ['He helped sort out meals.', 'w:help-out'],
      ['He takes the correct turn and continues on.', 'w:take-on'],
      ['You should cut a short slit.', 'w:cut-short'],
      ['She was there to help.', 'w:be-to'], // 倒装
      ['They train their thinking skills through tests.', 'w:think-through'],
      ['She opened the door and smiled.', 'w:open-the-door'],
      ['Pick up the kids on time.', 'w:kid-on'],
      ['It made the team stand out.', 'w:make-out'], // 宾语后面还有动词，前面是单数名词
      ['Did Tom let the ink run down?', 'w:let-sb-down'],
      ['What time does Tom get up?', 'w:do-up'],
      ['Tell me the price of the ticket.', 'w:tell-of'],
      ['Turn left into King Street.', 'w:turn-into'],
      ['I will call you in the afternoon.', 'w:call-in'], // in 后面是冠词加时间
      ['Take the bus home.', 'w:take-home'],
      ['She was held against her will.', 'w:hold-against'],
      ['The house was set back from the road.', 'w:set-back'],
      ['He gets to work on time.', 'w:get-to-work-on-sth'],
      ['That’s all right.', 'w:thats-all'],
      // 逐行看生产新增后收紧的（BUB-600）
      ['Let me check you in.', 'w:let-in'], // 代词后面又有动词
      ['I would give it 3 stars out of four.', 'w:give-out'],
      ['Small changes bring improvements over time.', 'w:bring-over'],
      ['He has been looking all over.', 'w:look-over'],
      ['They build steel frames up to 40 meters tall.', 'w:build-up'],
      ['We went down into Italy, back up through France.', 'w:back-up'],
      ['We passed the National Bank on Elm Road.', 'w:bank-on-sb-sth'],
      ['The watch broke in a week.', 'w:break-in'],
      ['They counted in groups of ten.', 'w:count-in'],
      ['What does the job offer?', 'w:do-the-job'],
      ['Tell me the secret of getting high scores.', 'w:get-high'],
      ['Look at the example given in paragraph 4.', 'w:give-in'],
      ['Bring food or drinks to share.', 'w:drink-to-sb-sth'],
      ['What happened on Black Friday?', 'w:happen-on'],
      ['Have you ever lived on a farm?', 'w:live-on'],
      ['What can the club provide for teachers?', 'w:provide-for-sb'],
      ['The oranges were rolling in every direction.', 'w:roll-in'],
      ['He ran up the stairs.', 'w:run-up'],
      ['The wall has stood for centuries.', 'w:stand-for'],
      ['Let us talk over dinner.', 'w:talk-over'],
      ['Know what you want in life.', 'w:want-in'],
      ['We are working over the summer.', 'w:work-over'],
      ['He got there after walking over 10,000 steps.', 'w:walk-over'],
      ['comes to', 'w:come-to-do-sth'],
      // on、in、by、at 后面是地点（:place）
      ['Parrots are hurt when feeding on the ground.', 'w:feed-on'],
      ['We can sleep on the floor.', 'w:sleep-on'],
      ['The centre was built on an old sports field.', 'w:build-on'],
      ['A knock came on my door.', 'w:come-on'],
      ['They play at home.', 'w:play-at'],
      ['She lay in bed all day.', 'w:lie-in'],
      ['I saw a sign on the locked door.', 'w:sign-on'],
      ['She worked on a cruise ship.', 'w:work-on-sth'],
      ['It is hard prey to break into.', 'w:break-into'],
      ['Let the current carry you forward.', 'w:carry-forward'],
      ['Some even opt out of the events.', 'w:even-out'],
      ['Running on the same school track.', 'w:run-on'],
      ['The centre was built on an old sports field at Kings Road.', 'w:build-on'],
      ['What cannot be stored flows away.', 'w:store-away'],
      ['Turning his back on the guitar, he left.', 'w:turn-back'],
      ['Inside sat a cute rabbit toy with a sticky note.', 'w:toy-with'],
      ['We arrived at the schoolhouse.', 'w:arrive-at'],
      ['It is in the way you hope.', 'w:be-in-the-way'],
      ['He came at dawn on Monday.', 'w:dawn-on'],
      ['She put him on a diet of rice.', 'w:go-on-a-diet'],
      ['Why are plants good for you?', 'w:good-for-you'],
      ['I will not let it go to my head.', 'w:let-go'],
      ['These are the colors that make it up.', 'w:make-it-up-to-sb'],
      // BUB-611：首词是名词、介词归后面的时间、跑走掉躺＋地点
      ['The first step in making a decision is asking why.', 'w:step-in'],
      ['It was a small change and a major step in the right direction.', 'w:step-in'],
      ['She smiled and a quick look at him told her everything.', 'w:look-at'],
      ['People who took a big step in life smiled.', 'w:step-in'],
      ['The weather got even better.', 'w:get-even'],
      ['The changes near the surface turn about 20% of the ice into water.', 'w:turn-about'],
      ['The stain left a tiny spot on the shirt.', 'w:spot-on'],
      ['It is the greenest building in town.', 'w:build-in'],
      ['They published the result in Nature.', 'w:result-in'],
      ['The only exception came in 2021.', 'w:come-in'],
      ['The final straw came on Thursday.', 'w:come-on'],
      ['We will let you know the result in three days.', 'w:result-in'],
      ['He ran down the hallway.', 'w:run-down'],
      ['The bear ran to the lake.', 'w:run-to'],
      // 前后文条件，每类一条
      ['The salty liquid used to make cheese is cheap.', 'w:used-to'], // 词分属两个成分
      ['The event is run by the students.', 'w:run-by'],
      ['The park has much to see and all that it has to offer.', 'w:have-to'],
      ['Isn’t it boring to wait?', 'w:isnt-it'], // 整句口语后面还接着别的
      ['What gives you the right to say so?', 'w:what-gives'],
      ['We got in the habit of reading.', 'w:get-in'], // 属于更长的说法
      ['They live on their own terms.', 'w:on-ones-own'],
      ['Vintage Cash Cow is here to help.', 'w:cash-cow'], // 专名
      ['The team walked to the point where the road ends.', 'w:to-the-point'],
      ['Any question can be referred to the front desk.', 'w:refer-to'],
      ['This is the most amazing building in town.', 'w:build-in'],
      ['The second building in the street is new.', 'w:build-in'],
      ['Each step in the plan matters.', 'w:step-in'],
      ['This small step in the plan matters.', 'w:step-in'],
      ['The birds will fly at 7:00.', 'w:fly-at'],
      ['Kelly ran into Anne’s room.', 'w:run-into-sth'],
      ['The trees lay bare in the winter.', 'w:lay-bare'],
      ['He bathed in the sea every morning.', 'w:bathed-in'],
      ['She keeps the secret garden locked.', 'w:keep-a-secret'],
      ['She took the part of the engine that was broken.', 'w:take-the-part-of'],
      ['It’s a long way to go for a coffee.', 'w:a-long-way-to-go'],
      ['She wore a ring on one hand and a glove on the other.', 'w:on-one-hand'],
      ['He left the shed light on.', 'w:shed-light-on'],
      ['It’s a good deal.', 'w:a-good-deal'],
      ['I find his way of speaking odd.', 'w:find-ones-way'],
      ['Companies have to offer better pay.', 'w:have-to-offer'],
      ['You have to offer help.', 'w:have-to-offer'],
      ['We have to offer them all that we can.', 'w:have-to-offer'],
      ['This is what Finns have to offer the rest of the world.', 'w:have-to'],
      ['So, what’s your take on this?', 'w:take-on'],
      ['The name is a clever take on “handicap”.', 'w:take-on'],
      ['He decided on his own initiative to help.', 'w:on-ones-own'],
      ['The man on the other end of the line paused.', 'w:end-of-the-line'],
      ['She got a good deal on the car.', 'w:a-good-deal'],
    ]) assert(!phrasesIn(raw).some(row => row.startsWith(`${id}=`)), `${raw} must not give ${id}, got ${phrasesIn(raw).join('; ')}`)
    {
      // pattern.contexts 的写法：键、词类拼错了会静默地全挡或全放。
      const KEYS = new Set(['is', 'notIs', 'before', 'notBefore', 'after', 'notAfter', 'inside', 'notInside', 'sentence', 'notSentence', 'subject', 'near', 'notNear', 'next', 'notNext', 'earlier', 'notEarlier', 'notLast'])
      let withContexts = 0
      for (const entry of real.values()) {
        // swaps 的键拼错了（不在 tokens 里）也是静默不生效。
        for (const [token, others] of Object.entries(entry.pattern?.swaps ?? {})) {
          assert(entry.pattern.tokens.includes(token) && entry.pattern.modifiers, `${entry.entryId} swaps ${token} is one of its tokens, with modifiers`)
          assert(Array.isArray(others) && others.every(word => word === fold(word) && !/\s/u.test(word)), `${entry.entryId} swaps ${token} lists folded words`)
        }
        if (entry.pattern?.plain !== undefined) assert(entry.pattern.plain.length > 0 && entry.pattern.plain.every(kind => ['noun', 'time', 'place'].includes(kind)), `${entry.entryId} plain lists noun, time or place`)
        // 中间不能夹代词的也要写明原因（BUB-715）。
        if (entry.pattern?.noObject !== undefined) assert(typeof entry.pattern.noObject === 'string' && entry.pattern.noObject.length > 10, `${entry.entryId} noObject gives the reason`)
        // 不放开的词条要写明原因（BUB-600）。
        if (entry.pattern?.registeredOnly !== undefined) assert(typeof entry.pattern.registeredOnly === 'string' && entry.pattern.registeredOnly.length > 10, `${entry.entryId} registeredOnly gives the reason`)
        if (entry.pattern?.contexts === undefined) continue
        withContexts++
        assert(entry.kind === 'phrase' && Array.isArray(entry.pattern.contexts) && entry.pattern.contexts.length > 0, `${entry.entryId} contexts is a non-empty list`)
        for (const rule of entry.pattern.contexts) {
          assert(Object.keys(rule).length > 0, `${entry.entryId} has an empty context rule`)
          for (const [key, list] of Object.entries(rule)) {
            assert(KEYS.has(key), `${entry.entryId} context key ${key}`)
            assert(Array.isArray(list) && list.length > 0, `${entry.entryId} ${key} lists words`)
            for (const word of ['next', 'notNext'].includes(key) ? list.flatMap(run => run.split(' ')) : list) assert(word.startsWith(':') ? CONTEXT_CLASS_NAMES.includes(word) && !['is', 'notIs', 'sentence', 'notSentence', 'subject'].includes(key) && (word !== ':place' || ['after', 'notAfter'].includes(key)) && (word !== ':thing' || key === 'notAfter') : word === fold(word) && !/\s/u.test(word),
              `${entry.entryId} ${key}: ${word} is a folded word or a known class`)
          }
        }
      }
      assert(withContexts > 150, `${withContexts} entries carry contexts`)
    }
    {
      // dict-update 核对匹配器给的行：要用 phraseChecker 取的词条，原词条不认展开的写法。
      const checkEntry = phraseChecker(real)
      for (const [raw, id] of [['It plays a key role in this.', 'w:play-a-role'], ['He shook his head.', 'w:shake-ones-head']]) {
        const row = match('paper-x', { raw, groupId: 'group:x:reading-a', kind: 'paragraph', id: 'p1', hash: hashPhraseBlock(raw) }).find(row => row.entryId === id)
        assert(locatePhraseOccurrence(normalizePhraseText(raw), row, row.sentenceText, checkEntry(real.get(id))), `${raw} is located with phraseChecker`)
      }
    }
    {
      const run = (groupId, raw) => match('p', { raw, groupId, kind: 'paragraph', id: 'x', hash: hashPhraseBlock(raw) })
        .map(row => `${row.entryId}:${row.surface}`)
      const fill = 'group:p:grammar-fill'
      const lookForward = run(fill, 'We look forward to __61__ (see) you.')
      assert(lookForward.includes('w:look-forward-to:look forward to'), 'a phrase before the gap still matches')
      assert(!lookForward.some(row => row.endsWith(':see')), 'the hint (see) is not a row')
      // 没有一行（单词或短语的任何一段）落在空、题号或提示词上；短语不跨空。
      for (const raw of ['They take __62__ part in it.', 'They took 56 ____ (active) part in it.', 'It 57.____ (be) a 3 __ (wonder) day, look ___ (forward) to it.']) {
        const rows = match('p', { raw, groupId: fill, kind: 'paragraph', id: 'x', hash: hashPhraseBlock(raw) })
        const holes = [...raw.matchAll(/\d*\s*\.?\s*_+\s*\d*\s*_*|\([a-z ]+\)/gu)].map(hole => [hole.index, hole.index + hole[0].length])
        for (const row of rows) {
          for (const [from, to] of row.parts ?? [[row.start, row.end]]) {
            assert(!holes.some(([a, b]) => from < b && a < to), `row ${row.entryId} at ${from}-${to} sits on a gap or hint in ${raw}`)
          }
          if (match.phraseIds.has(row.entryId)) assert(!holes.some(([a, b]) => a >= row.start && b <= row.end), `phrase ${row.entryId} crosses a gap in ${raw}`)
        }
        assert(rows.some(row => row.entryId === 'w:it'), `words after the gap still count in ${raw}`)
      }
      const numbered = run(fill, 'Too much fat stops it from 57._____(absorb) by the body.')
      assert(!numbered.some(row => /:(?:57|absorb)$/.test(row)), 'a numbered gap (57._____) and a hint right after it are not rows')
      assert(numbered.includes('w:body:body'))
      assert.deepEqual(run(fill, 'They take part in it.'), run('group:p:cloze', 'They take part in it.'), 'a grammar-fill sentence without a gap is matched as before')
      // 完形、七选五不走这条规则：含空的句子一字不变（空本来就不是词，括号里的词照常算）。
      const cloze = run('group:p:cloze', 'We look forward to __61__ (see) you.')
      assert(cloze.includes('w:see:see'), 'cloze is unchanged: words in brackets still count there')
      // 完形、七选五和阅读一样走老路：含空、带括号、带题号的句子，三种题组逐行相同（规则只对语法填空生效）。
      for (const raw of ['We look forward to __61__ (see) you.', 'Too much fat stops it from 57._____(absorb) by the body.',
        'They took 56 ____ (active) part in it.', '__41__ It was the first time she had taken part in such a race.']) {
        const reading = run('group:p:reading-a', raw)
        assert.deepEqual(run('group:p:cloze', raw), reading, `cloze rows unchanged for ${raw}`)
        assert.deepEqual(run('group:p:seven-choices', raw), reading, `seven-choices rows unchanged for ${raw}`)
      }
    }
    // BUB-518 升词条（Owner 12-16）：anymore 是短语 any more 的写法变体，单 token 也计进短语；cannot 挂 can 的否定形。
    assert(phrasesIn("She doesn't live here anymore.").includes('w:any-more=anymore'))
    const wordsIn = raw => match('paper-x', { raw, groupId: 'group:x:reading-a', kind: 'paragraph', id: 'p1', hash: hashPhraseBlock(raw) })
      .filter(row => !match.phraseIds.has(row.entryId)).map(row => `${row.entryId}=${row.surface}`)
    assert(wordsIn('You cannot miss it.').includes('w:can=cannot'))
    assert(wordsIn('She practiced every day.').includes('w:practice=practiced'))
    // 同样的字母、写法或前后文不同就是另一个词（shared-forms.json 的 pointed，BUB-608）。
    for (const [raw, yes, no] of [
      ['The LED lamp led us home.', ['w:led=LED', 'w:lead=led'], ['w:lead=LED', 'w:led=led']],
      ['Two LEDs are broken.', ['w:led=LEDs'], []],
      ['Take No. 5 to School No.3.', ['w:number=No'], ['w:no=No']],
      ['No. I have no 5 yuan note.', ['w:no=No', 'w:no=no'], ['w:number=No', 'w:number=no']],
      ['Open Mon–Fri 9:00, Sun 11.00–16.00', ['w:monday=Mon', 'w:friday=Fri', 'w:sunday=Sun'], ['w:sun=Sun']],
      ['The Sun rose. They sat 5 in a row.', ['w:sun=Sun', 'w:sit=sat'], ['w:sunday=Sun', 'w:saturday=sat']],
      ['It runs from Jan. 18 to 7 Mar 2026.', ['w:january=Jan', 'w:march=Mar'], []],
      ['Jan Smith and Gao Jun met.', [], ['w:january=Jan', 'w:june=Jun']],
      ['He saw a saw in the truck.', ['w:see=saw', 'w:saw=saw'], []],
      ['She felt cold in a felt hat.', ['w:feel=felt', 'w:felt=felt'], []],
      ['Wool fibres can become felt.', ['w:felt=felt'], ['w:feel=felt']],
      ['The effects were felt by many, and she felt better.', ['w:feel=felt'], ['w:felt=felt']],
      ["The LED's light and the saw's blade.", ['w:led=LED', 'w:see=saw'], ['w:lead=LED']],
      ["He held a saw's handle.", ['w:saw=saw'], ['w:see=saw']],
      ['A saw is sharp. Vitamin A saw an increase.', ['w:saw=saw', 'w:see=saw'], []],
      ['The answer is no. 20 students came.', ['w:no=no'], ['w:number=no']],
      ['Stay at No 124 by the sea.', ['w:number=No'], ['w:no=No']],
      ['You can take bus No.', ['w:number=No'], ['w:no=No']],
      ['No.', ['w:no=No'], ['w:number=No']],
      ['No. The bus is full.', ['w:no=No'], ['w:number=No']],
      ['Did he come by car? No.', ['w:no=No'], ['w:number=No']],
      ['She felt accomplished after binding the book.', ['w:accomplished=accomplished', 'w:binding=binding'], []],
      // 钟点后的 am / pm，和普通词同形的缩写（BUB-620）。
      ['It opens from 10 am to 5PM.', ['w:a.m.=am', 'w:p.m.=PM'], ['w:be=am']],
      ['In 2020 am I ten? I am.', ['w:be=am'], ['w:a.m.=am']],
      ['The WHO’s advice for IT staff', [], ['w:who=WHO', 'w:it=IT']],
      ['HOW IT WORKS and who it helps', ['w:it=IT', 'w:who=who', 'w:it=it'], []],
      ['STEM subjects', ['w:stem=STEM'], []],
      ['Wool gloves, she felt, were warm.', ['w:feel=felt'], ['w:felt=felt']],
      ['He spoke of her writings in a cafe\u0301.', ['w:speak=spoke', 'w:write=writings', 'w:caf\u00e9=cafe\u0301'], ['w:spoke=spoke']],
      ['Her r\u00e9sum\u00e9 is at the cafe\u2019s door; the spokes broke.', ['w:resume=r\u00e9sum\u00e9', 'w:caf\u00e9=cafe', 'w:spoke=spokes'], []],
      ['Its meaning is clear.', ['w:meaning=meaning', 'w:mean=meaning'], []],
    ]) {
      const got = wordsIn(raw)
      for (const item of yes) assert(got.includes(item), `${raw} should give ${item}: ${got.join(' ')}`)
      for (const item of no) assert(!got.includes(item), `${raw} should not give ${item}`)
    }
    {
      // 只改变形的标签（文字没变）也会让 writings 认不认变样：指纹和版本都要跟着变。
      const write = real.get('w:write')
      const retagged = { ...write, forms: write.forms.map(form => form.form === 'writing' ? { ...form, tags: ['participle'] } : form) }
      const [was, now] = [write, retagged].map(entry => new Map([['w:write', entry]]))
      assert.notEqual(matcherVersionFor(was), matcherVersionFor(now), 'the tags spelledForms reads are part of the matcher version')
      assert(changedMatchKeys(matchKeysFor(was), matchKeysFor(now)).sets.some(set => set.includes('writings')), 'a tag change reaches the papers with writings')
    }
    // Phrases that are not expanded keep the fingerprint they had before (no rebuild for them).
    const keys = matchKeysFor(real)
    const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16)
    for (const id of ['w:boarding-school', 'w:in-secret', 'w:post-office']) {
      const entry = real.get(id)
      const forms = [entry.headword, ...entry.variants, ...entry.forms.map(({ form }) => form)]
      const patterns = [...entry.pattern?.alternatives ?? [], ...forms.map(text =>
        tokens(fold(text)).map(([token]) => token === "one's" ? { slot: token } : token))]
      assert.equal(keys.get(id).fp, digest(['phrase', entry.headword, entry.variants, forms, patterns]), `${id} keeps its fingerprint`)
    }
    {
      const entry = real.get('w:shake-ones-head')
      const forms = [entry.headword, ...entry.variants, ...entry.forms.map(({ form }) => form)]
      const patterns = [...entry.pattern?.alternatives ?? [], ...forms.map(text =>
        tokens(fold(text)).map(([token]) => token === "one's" ? { slot: token } : token))]
      assert.notEqual(keys.get('w:shake-ones-head').fp, digest(['phrase', entry.headword, entry.variants, forms, patterns]),
        'an expanded phrase gets a new fingerprint (the incremental rebuild reaches it)')
      assert(keys.get('w:shake-ones-head').keys.sets.some(set => set.includes('shook')), 'its token sets carry the inflected first word')
    }
  }
  execFileSync(process.execPath, [path.resolve(import.meta.dirname, 'paper-dictionary/yiwu-lists.mjs'), '--check'], { stdio: 'pipe' })
  execFileSync(process.execPath, [path.resolve(import.meta.dirname, 'paper-dictionary/pep-junior-lists.mjs'), '--check'], { stdio: 'pipe' })
  // The server reads and builds the same entries and matcher in slices.
  let pauses = 0
  const sliced = await readMatchEntriesAsync(path.resolve(import.meta.dirname, '..'), { pause: async () => { pauses++ }, sliceMs: 0 })
  assert.deepEqual([...sliced], [...real], 'readMatchEntriesAsync reads what readMatchEntries reads')
  assert.deepEqual(sliced.sharedForms, real.sharedForms)
  assert.deepEqual(sliced.pointedForms, real.pointedForms)
  assert(pauses > 100, 'readMatchEntriesAsync gives the event loop back while it parses')
  const matcherSteps = createIndexMatcherSteps(real)
  let built = matcherSteps.next()
  let matcherYields = 0
  for (; !built.done; built = matcherSteps.next()) matcherYields++
  assert(matcherYields > 10, 'the index matcher is built in steps')
  const sample = { raw: 'He addressed the framework of the frameworks carefully.', groupId: 'group:x:reading-a', kind: 'paragraph', id: 'p1', hash: 'h' }
  assert.deepEqual(built.value('paper-x', sample), createIndexMatcher(real)('paper-x', sample))
  // A whole article merged into one block still yields after each sentence while it is matched.
  const merged = { ...sample, raw: Array.from({ length: 60 }, (_, i) => `He addressed framework ${i} carefully.`).join(' ') }
  const blockSteps = built.value.steps('paper-x', merged)
  let sentenceYields = 0
  let matchedBlock = blockSteps.next()
  for (; !matchedBlock.done; matchedBlock = blockSteps.next()) sentenceYields++
  assert(sentenceYields >= 60, `one yield per sentence (${sentenceYields})`)
  assert.deepEqual(matchedBlock.value, built.value('paper-x', merged))
  // A parts-only form only checks the fixed words of a slotted pattern: "so that" (purpose) goes to
  // w:so-that-phrase, not to w:so-that (so … that …) by the entryId tie-break; so tired that still does.
  const twinMatch = createIndexMatcher(real)
  const twinText = 'She saved money so that she could travel. He was so tired that he slept. I went up to her.'
  const twins = phraseWinners(twinMatch('paper-x', { ...sample, raw: twinText, hash: hashPhraseBlock(twinText) })
    .filter(row => twinMatch.phraseIds.has(row.entryId))).sort((a, b) => a.sentence - b.sentence).map(row => [row.entryId, row.surface])
  assert.deepEqual(twins, [['w:so-that-phrase', 'so that'], ['w:so-that', 'so tired that'], ['w:go-up-to', 'went up to']],
    JSON.stringify(twins))
  // BUB-715：整个夹在空位里的短语照旧自己成一行；只搭上一半的、共用一个词的仍然只留一个；中间夹修饰词的整段算。
  for (const [raw, want] of [
    ['Where are first aid workers supposed to wait?', ['w:be-supposed-to', 'w:first-aid']],
    ['The errors cancel each other out.', ['w:cancel-out', 'w:each-other']],
    ['This note will bring you up to date.', ['w:bring-sb-up-to-date']],
  ]) {
    const kept = phraseWinners(twinMatch('paper-x', { ...sample, raw, hash: hashPhraseBlock(raw) })
      .filter(row => twinMatch.phraseIds.has(row.entryId))).map(row => row.entryId).sort()
    assert.deepEqual(kept, want, raw)
  }
  // pattern.followedBy: w:that-is「即」only before a comma, not in a relative clause (判义 12-16).
  const thatIsText = 'Magic is a form of entertainment that is based on pretending. That is by design. Most of them, that is, the older ones, stayed.'
  const thatIs = twinMatch('paper-x', { ...sample, raw: thatIsText, hash: hashPhraseBlock(thatIsText) })
    .filter(row => row.entryId === 'w:that-is').map(row => [row.sentence, row.surface])
  assert.deepEqual(thatIs, [[3, 'that is']], JSON.stringify(thatIs))
  // otter-data/entry-redirects.json: a merged entry stays a file but makes no rows; every sense it had goes
  // somewhere (the rehome table of sense-moves.json; null = not moved) or is listed as notMoved; no chains, no loops.
  const dataDir = path.resolve(import.meta.dirname, '../server/paper-dictionary/otter-data')
  const { redirects } = JSON.parse(readFileSync(path.join(dataDir, 'entry-redirects.json'), 'utf8'))
  const { moves = {}, rehome = {} } = JSON.parse(readFileSync(path.join(dataDir, 'sense-moves.json'), 'utf8'))
  const sensesOf = id => JSON.parse(readFileSync(path.join(dataDir, 'entries', `${id.replace(':', '-')}.json`), 'utf8')).senses
  for (const [from, { to, notMoved = [], requeue = [] }] of Object.entries(redirects)) {
    assert(real.has(from) && real.has(to), `redirect ${from} -> ${to}: both entries exist`)
    assert(!redirects[to] && from !== to, `redirect ${from} -> ${to} is not a chain or a loop`)
    assert.equal(real.get(from).redirectTo, to, 'readMatchEntries marks the redirect')
    for (const { senseId } of sensesOf(from)) {
      assert(Object.hasOwn(rehome, senseId) || notMoved.includes(senseId), `redirect ${from}: sense ${senseId} has no rehome target and is not notMoved`)
      const target = rehome[senseId]
      // requeue: one old sense spreads over several kept senses, so its places are judged again (null target).
      assert.equal(requeue.includes(senseId), Object.hasOwn(rehome, senseId) && target === null, `redirect ${from}: ${senseId} without a target is listed as requeue`)
      if (target) assert(sensesOf(target.split('#')[0]).some(sense => sense.senseId === target), `rehome ${senseId} -> ${target} exists`)
    }
  }
  // The entry page lists senses by origin (gaokao / mock) plus the folded ones: an unfolded sense of origin
  // dictionary shows nowhere, so a dictionary sense stays folded until its counts give it a paper origin.
  for (const name of readdirSync(path.join(dataDir, 'entries'))) {
    const { senses } = JSON.parse(readFileSync(path.join(dataDir, 'entries', name), 'utf8'))
    for (const sense of senses) assert(sense.origin !== 'dictionary' || sense.folded, `${sense.senseId}: origin dictionary must be folded`)
  }
  // form-bases.json (BUB-561): found, left, means… carry their base verb's senses. A stale file would list withdrawn
  // senses or drop a new shared form, so it must equal what build-form-bases.mjs builds now.
  const formBases = readFormBases(dataDir)
  const rootDir = path.resolve(import.meta.dirname, '..')
  assert.deepEqual(formBases, buildFormBases(rootDir), 'form-bases.json is stale: run scripts/paper-dictionary/otter-index/build-form-bases.mjs')
  const formDictionary = openOtterDictionary(rootDir)
  const formSnapshot = Object.fromEntries(Object.entries(JSON.parse(readFileSync(formSnapshotPath(rootDir), 'utf8')).forms)
    .map(([form, item]) => [form, { judged: Object.keys(item.judged).map(id => moves[id] ?? id) }]))
  for (const [form, base] of Object.entries(formBases)) {
    const got = formDictionary.formBase(base.ownId)
    assert(got && got.senses.length === base.senses.length && got.entry.entryId === base.entryId, `${form} opens its base entry`)
  }
  assert.equal(formDictionary.formBase('w:found').first, true, 'found is mostly the past of find, so find comes first')
  assert.equal(formDictionary.formBase('w:rose').first, formBases.rose.judged.base > formBases.rose.judged.own, 'the judged counts decide the order')
  assert.equal(formDictionary.formBase('w:find'), null, 'a plain headword has no base section')
  // Every paper's source label carries its year once; a title without the volume name takes it from the paper id.
  assert.equal(shortPaperTitle('paper-gaokao-2021-i', '2021年普通高等学校招生全国统一考试英语'), '2021 新高考 I 卷')
  assert.equal(shortPaperTitle('paper-gaokao-2024-national-a', '2024年普通高等学校招生全国统一考试英语'), '2024 全国甲卷')
  assert.equal(shortPaperTitle('paper-mock-x-2026-03', '2026年高三英语试题'), '2026年高三英语试题')
  // BUB-658：考试类别写全，几市合考照写，同一处考几次分得开。
  for (const [paperId, title, short] of [
    ['paper-mock-shandong-qingdao-2026-03-first-adaptive-test', '青岛市2026年高三年级第一次适应性检测英语试题', '2026 青岛 3 月适应性检测'],
    ['paper-mock-fujian-putian-2026-05-adaptability-exam', '莆田市2026届高中毕业班适应性练习 英语试题', '2026 莆田 5 月适应性练习'],
    ['paper-mock-shandong-yantai-2026-03-first-diagnostic-test', '烟台市2026年高考第一次诊断性测试英语试题卷', '2026 烟台 3 月诊断性测试'],
    ['paper-mock-henan-four-cities-2026-01', '河南省洛阳、许昌、平顶山、济源四市2025—2026学年高三年级第二次质量检测英语试题', '2026 洛阳等四市 1 月检测'],
    ['paper-mock-hebei-shijiazhuang-2025-m2', '石家庄市2025届普通高中毕业年级教学质量检测（二）', '2025 石家庄第二次检测'],
    ['paper-mock-shanxi-taiyuan-2025-m2', '太原市2025年高三年级模拟考试（二）', '2025 太原二模'],
    ['paper-mock-zhejiang-qiangji-alliance-2025-08-senior-three-joint-exam', '浙江强基联盟2025年8月高三联考 英语试题', '2025 浙江强基联盟 8 月联考'],
    // 卷名印的年月和卷号对不上时按卷名；区里自己出的卷写区名；同一所学校一种写法。
    ['paper-mock-zhejiang-hangzhou-xuejun-2025-12-gaokao-adaptability-exam', '杭州学军中学2026年1月高考考前适应性考试英语试题', '2026 杭州学军中学 1 月适应性考试'],
    ['paper-mock-zhejiang-shaoxing-keqiao-2025-12-senior-three-adaptability-exam', '绍兴市柯桥区2026年1月浙江省高考科目考试 高三英语 适应性试题', '2026 绍兴柯桥 1 月适应性检测'],
    ['paper-mock-zhejiang-jinhua-yiwu-shaoxing-keqiao-2026-05-adaptability-exam', '金华义乌市、绍兴柯桥区 2026 年 5 月浙江省普通高中适应性考试英语试题', '2026 义乌、柯桥 5 月适应性考试'],
    ['paper-mock-x-2026-05', '2026年5月嵊州市高(选)考科目适应性考试英语试题', '2026 嵊州 5 月适应性考试'],
    ['paper-mock-x-2026-05', '杭州第二中学2026年5月高三年级适应性检测英语学科试题卷', '2026 杭州二中 5 月适应性检测'],
    ['paper-mock-shandong-qingdao-2026-sep-opening', '青岛市2026届高三上学期开学考试英语', '2025 青岛市开学考试'],
    ['paper-mock-shandong-jiuwu-2026-sep-opening', '2026届全国九五高中协作体高三上学期开学质量检测英语', '2025 全国九五高中协作体开学质量检测'],
    ['paper-mock-x-2026-01', '南京市、盐城市2025-2026学年度第一学期期末调研测试 高三英语', '2026 南京 1 月期末'],
    ['paper-mock-x-2025-11', '2025学年第一学期浙江省9+1高中联盟高三年级期中考试 英语试题', '2025 浙江省9+1高中联盟期中考试'],
    ['paper-mock-hubei-tengyun-2025-08', '湖北省「腾·云」联盟2025-2026年度上学期八月联考高三英语试题', '2025 湖北省「腾·云」联盟 8 月联考'],
    ['paper-mock-hubei-eight-schools-2025-10-senior-three-monthly-exam', '湖北省2025-2026学年度上学期高三八校10月月考英语学科试题卷', '2025 湖北省八校 10 月月考'],
    ['paper-mock-x-2024-10', '2024年10月江浙皖高中（县中）发展共同体高三联考英语试题', '2024 江浙皖县中 10 月联考'],
  ]) assert.equal(shortPaperTitle(paperId, title), short)
  const titles = readdirSync(path.join(dataDir, 'entries')).flatMap(name => JSON.parse(readFileSync(path.join(dataDir, 'entries', name), 'utf8')).senses)
    .flatMap(sense => (sense.examples ?? []).map(({ source }) => [source.paperId, source.paperTitle ?? '']))
  const undated = [...new Map(titles)].map(([paperId, title]) => [title, shortPaperTitle(paperId, title)])
    .filter(([title, short]) => /\d\s*月|[一二三四五六七八九十]月(?!考)/u.test(title) && !/月(?!考)|第[一二三四五六七八九十]+次|模$/u.test(short))
  assert.deepEqual(undated, [], 'the month printed in a title is missing from the short title')
  assert.deepEqual([...new Map(titles)].map(([paperId, title]) => shortPaperTitle(paperId, title))
    .filter(short => /[^\s\d]\d{1,2}\s*月(?!\d)|\d月(?!\d)|[一二三四五六七八九十]月/u.test(short)), [], 'a month is written as 「 10 月」')
  const named = new Map(titles.map(([paperId, title]) => [paperId, shortPaperTitle(paperId, title)]))
  const labels = new Set(named.values())
  const sameName = [...named].filter(([paperId, short]) => [...named].some(([other, name]) => other !== paperId && name === short))
  assert.deepEqual(sameName, [], 'two papers share one short title')
  assert.deepEqual([...labels].filter(label => /(?:适应性|诊断性|摸底|[两二三四五六七八九十]地?)$/u.test(label)), [], 'a short title is cut inside a word')
  assert.deepEqual([...labels].filter(label => (label.match(/20\d\d/g) ?? []).length > 1), [], 'a source label repeats the year')
  // A long sentence without end punctuation (cut off by the page layout) shows only when the sense has no whole one (BUB-566).
  assert.equal(isHalfSentence('The bridge was closed to motor traffic so'), true)
  assert.equal(isHalfSentence('She said, “I will be there by six.”'), false)
  assert.equal(isHalfSentence('Dyeing and finishing'), false, 'short phrases are not cut-off sentences')
  assert.equal(isHalfSentence('she asked back.'), true, 'the tail of a sentence cut in the middle')
  assert.equal(isHalfSentence('note down'), false, 'an option phrase is not a cut-off sentence')
  assert.equal(isHalfSentence('iPhone sales rose again last year.'), false)
  assert.equal(isHalfSentence('What’s making him so sad?”), then suggest how he could help (“Maybe later.”).'), true)
  assert.equal(isHalfSentence('A) Fill in the form (in English) before you leave.'), false)
  for (const text of ['a) Fill in the form before you leave.', 'You can 1) call us, 2) write to us or 3) visit.', 'x-rays are harmful.',
    'Read the notes (see page 2) before you leave today.']) assert.equal(isHalfSentence(text), false, text)
  const pick = (...items) => readableExamples(items.map(([text, option]) => ({ text, option })),
    { textOf: item => item.text, isOption: item => Boolean(item.option) }).map(item => item.text)
  const [cut, phrase, body] = [['she praised his talent for acting on stage.'], ['His acting talent.', true], ['He has a talent for music.']]
  assert.deepEqual(pick(cut, phrase), [cut[0], phrase[0]], 'an option phrase does not replace a cut-off sentence')
  assert.deepEqual(pick(cut, phrase, body), [body[0], phrase[0]], 'a whole sentence of the passage takes the first place')
  assert.deepEqual(pick(phrase, cut, body), [phrase[0], body[0]], 'the order stays when the first one is not dropped')
  // 一句里挖了两个以上的空读不通（BUB-710），让位给最多一个空的完整句；只有它时照出。
  const blanks = ['They __55__ learned that the painting they __56__ was called a treasure.']
  const oneBlank = ['His __41__ to the music was full of excitement.']
  assert.equal(hasManyBlanks(blanks[0]), true)
  assert.equal(hasManyBlanks(oneBlank[0]), false)
  assert.equal(hasManyBlanks('He was __41 __ and then left.'), false, 'a blank with its number inside is one blank')
  assert.deepEqual(pick(blanks, oneBlank, body), [oneBlank[0], body[0]])
  assert.deepEqual(pick(oneBlank, blanks, phrase), [oneBlank[0], phrase[0]])
  assert.deepEqual(pick(blanks, phrase), [blanks[0], phrase[0]], 'an option phrase does not replace a sentence with blanks')
  assert.deepEqual(pick(blanks), blanks)
  assert.deepEqual(pick(cut, blanks, phrase, body), [body[0], phrase[0]])
  // 语法填空括号里的提示词就是那个空，不当例句。
  const isPrompt = (text, word) => { const start = [...text.slice(0, text.lastIndexOf(word))].length; return isBlankPrompt(text, start, start + word.length) }
  assert.equal(isPrompt('It is not unusual for graders __56__ (begin) computer classes.', 'begin'), true)
  assert.equal(isPrompt('It is not unusual for graders __56__ (begin) computer classes.', 'classes'), false)
  assert.equal(isPrompt('He saw a(n) __41__ in the yard (garden) today.', 'garden'), false)
  assert.equal(isPrompt('It is __39__ (especially applicable in an urban setting).', 'urban'), false)
  // 片名、店名里的词不说明词义。
  const inName = (text, word) => { const start = [...text.slice(0, text.indexOf(word))].length; return isInsideName(text, start, start + word.length) }
  assert.equal(inName('The result was Project Wild Thing, a film about children.', 'Thing'), true)
  assert.equal(inName('We ate at the Spring Garden near the station.', 'Spring'), true)
  assert.equal(inName('Farmers are endangering all living things there.', 'things'), false)
  assert.equal(inName('Spring Festival is near.', 'Spring'), false, 'the first word of a sentence is always capitalised')
  assert.equal(inName('We met on Monday and talked.', 'Monday'), false)
  assert.equal(inName('Dear Mum, thank you.', 'Mum'), false)
  // 切句把称呼和人名缩写后面的点当成句号（BUB-599）：两截都不当例句。
  assert.equal(isCutAtTitle('Meredith heard of John\'s idea, she thought it was a good one, too.', 'When Mrs. '), true)
  assert.equal(isCutAtTitle('In my opinion, Mr.'), true)
  assert.equal(isCutAtTitle('Tolkien would not be amused.', 'J. R. R. '), true)
  assert.equal(isCutAtTitle('This famous fantasy novel was written by J. ', '', 'K. Rowling in 1997.'), true)
  assert.equal(isCutAtTitle('It was written by J. ', '', 'Smith.'), true)
  assert.equal(isCutAtTitle('The new president was George W. ', 'He won. ', 'Bush.'), true)
  assert.equal(isCutAtTitle('Oranges are full of vitamin C. ', 'She is taller than I. ', 'They taste good.'), false)
  assert.equal(isCutAtTitle('Dr. Smith thanked Mr. Lee.', 'It was late at last. '), false)
  let halfOnly = 0
  for (const name of readdirSync(path.join(dataDir, 'entries'))) {
    const { entryId } = JSON.parse(readFileSync(path.join(dataDir, 'entries', name), 'utf8'))
    for (const sense of formDictionary.entryById(entryId)?.senses ?? []) {
      assert(sense.examples.every(({ source }) => !isErrorCorrectionGroup(source.groupId)), `${sense.senseId} shows a sentence from an error-correction task`)
      const halves = sense.examples.filter(({ text }) => isHalfSentence(text)).length
      // An option phrase (His acting talent.) is no reason to drop a cut-off sentence.
      const body = sense.examples.some(({ text, source }) => !isHalfSentence(text) && source.locator?.option === undefined)
      assert(halves === 0 || !body, `${sense.senseId} shows a cut-off sentence next to a whole one`)
      halfOnly += halves > 0
      const kind = { textOf: ({ text }) => text, isOption: ({ source }) => source.locator?.option !== undefined }
      assert(sense.examples.every(({ text, source }) => leadingBlankLength(text, source.groupId) === 0), `${sense.senseId}: starts with the blank of another sentence`)
      assert(!sense.examples.some(({ text }) => LEADING_MARK.test(text)), `${sense.senseId}: starts with a bullet or a paragraph label`)
      assert(!sense.examples.some(({ text }) => startsMidSentence(text)), `${sense.senseId}: starts with a comma, its beginning is lost`)
      const crowded = sense.examples.some(({ text }) => hasManyBlanks(text))
      assert(!crowded || !sense.examples.some(example => isReadableSentence(example, kind)), `${sense.senseId} shows a sentence full of blanks next to a readable one`)
      assert(sense.examples.every(({ text, highlightRanges: [[start, end]] = [[0, 0]] }) => !isBlankPrompt(text, start, end)), `${sense.senseId}: the word is the blank itself`)
    }
  }
  assert(halfOnly > 0, 'senses whose only sentence is cut off keep it')
  const found = (text, surface, over = {}) => { const start = [...text.slice(0, text.lastIndexOf(surface))].length
    return exampleOf({ entry: 'w:x', sense: 'w:x#s1', paper: 'paper-x', title: 'x', tier: 'mock', group: 'group:paper-x:cloze', paragraph: 'p1', hash: 'h',
      sentence: 1, start, end: start + [...surface].length, surface, text, before: '', after: '', ...over }, { headword: surface }) }
  const walk = found('  I’ll walk you over there. ', 'walk')
  assert.deepEqual([walk.text, walk.target], ['I’ll walk you over there.', { start: 7, end: 11 }], 'the target stays the place in the paper')
  const seven = { group: 'group:paper-x:seven-choices' }
  assert.equal(found('__38__ For fans, styling them helps.', 'styling', seven).text, 'For fans, styling them helps.', 'the blank of a missing sentence is cut')
  assert.equal(found('__38__ For fans, styling them helps.', 'styling').text, '__38__ For fans, styling them helps.', 'a cloze blank belongs to its sentence')
  assert.equal(leadingBlankLength('__38__ of them like it.', seven.group), 0)
  assert.equal(found('He meant out west, where', 'out west'), null, 'a short cut-off sentence is not picked either')
  assert.equal(found('I’ll walk you there.', 'walk', { group: 'group:paper-x:writing-short-error-correction' }), null)
  // Sentences for senses that have none (BUB-736): real papers first, then sentences without a blank or a continuation-task
  // label, one per paper, never the same sentence twice.
  const candidate = (paper, text, tier = 'mock', year = 2025) => ({ paper, text, tier, year, source: 'agent' })
  assert.deepEqual(pickExamples([
    candidate('m1', 'Paragraph 1: Later Tom walked alone through the dark park.'), candidate('m2', 'She __45__ walked home slowly in the rain.'),
    candidate('m3', 'She walked home slowly in the rain.'), candidate('m4', 'And so she walked home slowly in heavy rain!', 'mock', 2024),
    candidate('m3', 'They walked home slowly after the long game.'), candidate('g1', 'He walked to school every day that year.', 'gaokao', 2015),
    candidate('m5', 'We walked along the river until it was dark.', 'mock', 2023),
    { ...candidate('m6', 'He wrote his first book, Agents of Walked, while he was here.'), start: 35 },
  ], 5).map(({ paper }) => paper), ['g1', 'm3', 'm5', 'm1', 'm6'])
  // A sentence without a blank leads, even before a real paper.
  assert.deepEqual(pickExamples([candidate('g1', 'She __45__ walked home slowly in the rain.', 'gaokao'), candidate('m1', 'They walked home after the long game.')], 2)
    .map(({ paper }) => paper), ['m1', 'g1'])
  // Then a sentence of at most 45 words.
  assert.deepEqual(pickExamples([candidate('g1', `He walked ${'on and on '.repeat(16)}that year.`, 'gaokao'), candidate('m1', 'They reached home after the long game.')], 2)
    .map(({ paper }) => paper), ['m1', 'g1'])
  assert.equal('Paragraph 1: Inspired by them, I kept painting.'.replace(LEADING_MARK, ''), 'Inspired by them, I kept painting.')
  assert.equal('● Para. 2: He left.'.replace(LEADING_MARK, ''), 'He left.')
  assert.equal('Paragraph 2 explains why.'.replace(LEADING_MARK, ''), 'Paragraph 2 explains why.')
  assert.equal(startsMidSentence(', but long-distance friendships may require more care.'), true)
  assert.equal(isHalfSentence(', but long-distance friendships may require more care.'), true)
  assert.equal(isVerbFormOfNoun('masked', 'mask', 'n.'), true)
  assert.equal(isVerbFormOfNoun('seaweed', 'seaweed', 'n.'), false)
  assert.equal(isVerbFormOfNoun('masked', 'mask', 'v.'), false)
  assert.equal(found('It went so well that the U.S. ', 'well', { after: 'Fish and W' }), null, 'cut off at an abbreviation')
  assert.equal(found('It went so well in the U.S. ', 'well').text, 'It went so well in the U.S.')
  // 只有多空句、半截句可出的义项只许减（BUB-710）。涨了：照 better-examples.mjs 开头的步骤从生产索引另找句子；减了就把这两个数调低。
  const poor = poorExampleSenses(formDictionary, readdirSync(path.join(dataDir, 'entries')).map(name => JSON.parse(readFileSync(path.join(dataDir, 'entries', name), 'utf8')).entryId))
  const atMost = { blanks: 9, half: 38 }
  for (const [kind, limit] of Object.entries(atMost)) {
    const list = poor.filter(item => item.kind === kind).map(({ senseId }) => senseId)
    assert(list.length <= limit, `${list.length} senses (at most ${limit}) can only show a sentence that is ${kind === 'half' ? 'cut off' : 'full of blanks'}: ${list.join(', ')}`)
  }
  // The base section is about the page's own form (BUB-599): every sentence contains it and bolds it, not another form of
  // the base verb ("the traffic demand that is there is being addressed"), and the counts are of that form.
  const formRuntime = createPaperDictionaryRuntime({ rootDir, env: { QUESTION_BANK_PAPER_DICTIONARY: '1', QUESTION_BANK_OTTER_READS: 'git' } })
  // Senses are grouped, ordered and folded by how often they were judged over the whole library (BUB-552). A student gets
  // that order and their own counts, never the counts of papers they cannot open.
  {
    const useRuntime = createPaperDictionaryRuntime({ rootDir, env: { QUESTION_BANK_PAPER_DICTIONARY: '1' } })
    const file = JSON.parse(readFileSync(path.join(dataDir, 'entries', 'w-take.json'), 'utf8'))
    const [a, b, c, d, never] = [...file.senses].reverse().map(sense => sense.senseId)
    const use = (gaokaoPapers, gaokao, mockPapers, mock) => ({ gaokaoPapers, gaokao, mockPapers, mock })
    // a: many hits in one real paper; b: two real papers; c: mock papers only; d: one mock paper, seen by the student.
    const all = { [a]: use(1, 77771, 0, 0), [b]: use(2, 77772, 0, 0), [c]: use(0, 0, 77773, 77774), [d]: use(0, 0, 77775, 77776) }
    let uses = { all, own: { [d]: { gaokao: 0, mock: 1 } } }
    shareInsightsClient(() => ({ call: async (_index, op, args) => {
      if (uses === 'down') throw new Error('worker down')
      assert(op === 'otterSummary' && args.senses === true)
      return { entries: { [args.entryIds[0]]: { counts: { real: 0, mock: 1, papers: 0, byYear: {}, byType: {} }, ...(uses && { senseUses: uses }) } }, years: [], realPapers: 0 }
    } }))
    const entryOf = () => useRuntime.entry({ entryId: 'w:take', context: { authMode: 'open', otterIndex: { ready: true } }, userId: 'by-use' })
    const shape = senses => senses.map(({ senseId, origin, folded, counts }) => ({ senseId, origin, folded, counts }))
    try {
      const served = await entryOf()
      assert.equal(served.sensesByUse, true)
      assert.deepEqual(served.senses.slice(0, 4).map(sense => [sense.senseId, sense.origin, sense.folded]),
        [[b, 'gaokao', false], [a, 'gaokao', false], [d, 'mock', false], [c, 'mock', false]], 'papers before hits, real papers before mock ones')
      assert.equal(served.senses.length, file.senses.length)
      assert(served.senses.slice(4).every(sense => sense.folded && sense.origin === 'dictionary'), 'a sense never judged is folded')
      assert.deepEqual(served.senses.slice(4).map(sense => sense.senseId), file.senses.map(sense => sense.senseId).filter(id => !all[id]), 'and keeps the file order')
      assert(served.senses.some(sense => sense.senseId === never))
      assert.deepEqual(served.senses.map(sense => sense.counts).filter(counts => counts.gaokao + counts.mock > 0), [{ gaokao: 0, mock: 1 }], 'the counts are the reader\'s own')
      assert(!/7777\d|gaokaoPapers|senseUses/u.test(JSON.stringify(served)), 'the library counts stay on the server')
      // Nothing judged yet, a word being updated, or a worker that does not answer: as the entry file says.
      for (const missing of [{ all: {}, own: {} }, null, 'down']) {
        uses = missing
        const plain = await entryOf()
        assert.equal(plain.sensesByUse, undefined)
        assert.deepEqual(shape(plain.senses), shape(file.senses))
      }
    } finally {
      shareInsightsClient(null)
    }
  }
  // Withdrawn glosses stay in the entry files for editors; the entry API must not send them to the page (BUB-596).
  const withdrawn = readdirSync(path.join(dataDir, 'entries')).map(name => JSON.parse(readFileSync(path.join(dataDir, 'entries', name), 'utf8'))).find(entry => entry.entryId === 'w:hot-dog')
  assert(withdrawn.droppedSenses.length > 0, 'the sample entry has withdrawn senses')
  const served = await formRuntime.entry({ entryId: withdrawn.entryId, context: { authMode: 'open' }, userId: 'withdrawn' })
  assert.equal(served.droppedSenses, undefined)
  for (const { glossZh } of withdrawn.droppedSenses) assert(!JSON.stringify(served).includes(glossZh), `withdrawn gloss still served: ${glossZh}`)
  const skipped = new Set(readSenseSkipList(rootDir).ids)
  let bolded = 0
  for (const [form, base] of Object.entries(formBases)) {
    const { formBase: section } = await formRuntime.entry({ entryId: base.ownId, context: { authMode: 'open' }, userId: `form-${form}` })
    assert.equal(section.frequency, undefined, `${form}: no count without the index's paper total`)
    // A form never judged to its base verb (amazed) lists no sense: the page keeps only the link to the base entry.
    assert.equal(section.senses.length, base.senses.length, `${form}: the section lists the built senses`)
    if (section.senses.length === 0) assert.equal(section.first, false, `${form}: nothing to put first`)
    for (const { senseId } of section.senses) {
      assert(skipped.has(base.entryId) || formSnapshot[form].judged.some(id => id === senseId), `${form}: ${senseId} was never judged for this form`)
    }
    for (const { senseId, examples } of section.senses) {
      if (skipped.has(base.entryId)) assert.equal(examples.length, 1, `${form}: ${senseId} of a function word needs its picked sentence`)
      for (const example of examples) {
        const marked = example.highlightRanges.map(([start, end]) => [...example.text].slice(start, end).join('').toLowerCase())
        assert.deepEqual(marked, [form], `${form}: ${senseId} shows and bolds the page's own form`)
        bolded += 1
      }
    }
  }
  for (const [form, { examples }] of Object.entries(formBases)) for (const { group, text } of Object.values(examples)) {
    assert(!isErrorCorrectionGroup(group) && !isCutAtTitle(text), `${form}: ${text} may not be an example`)
  }
  const rows = [{ paper: 'p', group: 'group:p:writing-short-error-correction', text: 'I found an rock.', before: '' },
    { paper: 'p', group: 'group:p:reading-a', text: 'Green took the watch they had found.', before: 'Then Mr. ' },
    { paper: 'p', group: 'group:p:reading-a', text: 'Jenna found the bread.', before: 'some milk. ' }]
  assert.deepEqual(formSnapshotFrom(rows.map(row => ({ k: 'example', form: 'found', sense: 'w:find#s1', ...row })), 'now').forms.found.examples.map(item => item.text),
    ['Jenna found the bread.'], 'error-correction and title-cut sentences stay out of the snapshot')
  assert(bolded > 60, `the base sections were really checked (${bolded})`)
  // The badge of the section: papers the reader cannot see are left out, real papers count as papers, mock ones as groups.
  const [realPaper, realPaper2, mockPaper] = ['paper-gaokao-2021-i', 'paper-gaokao-2024-national-a', 'paper-mock-x-2026-03']
  assert.deepEqual(formCounts({ [realPaper]: [3, 2], [realPaper2]: [1, 1], [mockPaper]: [5, 4] }, id => id === realPaper2),
    { real: 3, papers: 1, mock: 5, mockGroups: 4, byYear: { 2021: 3 } })
  const being = formCounts(formBases.being.counts, () => false)
  assert(being.real > 0 && being.real < 200, 'being counts the word being, not all of be')
  for (const [form, item] of Object.entries(formBases)) if (item.newOwn && !item.sole) assert.equal(formDictionary.formBase(item.ownId).first, false, `${form}: an entry that was not in the index yet lists itself first`)
  // lighter and cooler are comparatives, not verb forms: the base section lists the adjective, and it leads while the new headword is unjudged.
  for (const form of ['lighter', 'cooler']) {
    const { label, first, senses } = formDictionary.formBase(`w:${form}`)
    assert(label === '比较级' && first && senses.length > 0 && senses.every(sense => /^ad[jv]/u.test(sense.pos)), `${form}: the adjective it compares comes first`)
  }
  assert.equal(formDictionary.formBase('w:saw').first, true, 'a sole form (saw is see in the papers) lists the base verb first')
  assert.deepEqual(['led', 'LED', 'LEDs'].map(word => [formDictionary.findId(word), formDictionary.search(word).entryId]),
    [['w:lead', 'w:lead'], ['w:led', 'w:led'], ['w:led', 'w:led']], 'an acronym never takes the lower-case verb form')
  assert.equal(formDictionary.search('led').alternatives[0].entryId, 'w:led')

  // sense-moves.json moves (BUB-561): a withdrawn sense is gone from the entry files, so no page, packet or judge offers
  // it; its target is a live sense, never another withdrawn one. Data files keyed by sense must not keep it either.
  const liveSenses = new Set(readdirSync(path.join(dataDir, 'entries'))
    .flatMap(name => JSON.parse(readFileSync(path.join(dataDir, 'entries', name), 'utf8')).senses.map(sense => sense.senseId)))
  const movesProblems = (table, live) => Object.entries(table).flatMap(([senseId, target]) => [
    live.has(senseId) ? `${senseId} is listed in moves but still in the entry file` : null,
    target !== null && !live.has(target) ? `${senseId} -> ${target}: the target is not a live sense` : null,
  ].filter(Boolean))
  assert.deepEqual(movesProblems(moves, liveSenses), [], 'sense-moves.json moves agrees with the entry files')
  assert.equal(movesProblems({ 'w:find#s1': 'w:find#s2', 'w:x#s1': 'w:x#s2' }, liveSenses).length, 2, 'both kinds are reported')
  // Registering a sense is not enough: BUB-600 listed 7 phrase senses here and never wrote them into the entries.
  const registered = Object.keys(JSON.parse(readFileSync(path.join(dataDir, 'editorial-senses.json'), 'utf8')))
  assert.deepEqual(registered.filter(id => !liveSenses.has(id)), [], 'every sense in editorial-senses.json is in its entry file')
  for (const [file, field] of [['editorial-senses.json', null], ['sense-familiarity.json', 'senses']]) {
    const data = JSON.parse(readFileSync(path.join(dataDir, file), 'utf8'))
    assert.deepEqual(Object.keys(field ? data[field] : data).filter(id => Object.hasOwn(moves, id)), [], `${file} keeps no withdrawn sense`)
  }
  for (const senseId of REHOMED_BEFORE_RECORD) assert(Object.hasOwn(rehome, senseId), `${senseId} was copied before the record of done keys`)
  for (const [senseId, target] of Object.entries(rehome)) {
    const from = senseId.split('#')[0]
    // used to「习惯于」 (BUB-716): one sense of a living phrase that is the same sense as another phrase. It is also in
    // moves, so stored ids resolve; both patterns changed with it, so its papers are matched again in the same reconcile.
    if (!redirects[from] && target && moves[senseId] === target) {
      assert(real.get(from).kind === 'phrase' && real.get(target.split('#')[0]).kind === 'phrase', `rehome ${senseId}: phrases only`)
      continue
    }
    assert(redirects[from], `rehome ${senseId}: only senses of a redirected entry are re-homed`)
    assert(target === null || target.split('#')[0] === redirects[from].to, `rehome ${senseId} -> ${target}: into the entry it redirects to`)
  }
  for (const ids of Object.values(real.sharedForms)) assert(!ids.some(id => redirects[id]), `shared-forms lists a redirected entry: ${ids}`)
  assert.deepEqual(sliced.get('w:how-about-doing-sth').redirectTo, 'w:how-about-sth', 'readMatchEntriesAsync marks redirects too')
  const mergedText = 'How about going out tonight? She brought these old ideas to life.'
  const mergedRows = entries => {
    const match = createIndexMatcher(entries)
    return match('paper-x', { ...sample, raw: mergedText, hash: hashPhraseBlock(mergedText) })
      .filter(row => match.phraseIds.has(row.entryId)).map(row => row.entryId)
  }
  const unmarked = new Map([...real].map(([id, entry]) => [id, { ...entry, redirectTo: undefined }]))
  unmarked.sharedForms = real.sharedForms
  assert(mergedRows(unmarked).includes('w:how-about-doing-sth'), 'without the redirect the source entry matches')
  const redirectedRows = mergedRows(real)
  assert(!redirectedRows.some(id => redirects[id]), `redirected entries make no rows: ${redirectedRows}`)
  assert(redirectedRows.includes('w:how-about-sth') && redirectedRows.includes('w:bring-to-life'), `the kept entries take them: ${redirectedRows}`)
  assert(!matchKeysFor(real).has('w:how-about-doing-sth'), 'a redirected entry has no match key')
  // match: true (BUB-716): the merged entry's own spellings still match, at the same place and under the same
  // conditions, but the row belongs to the kept entry, so what was judged there moves over without a re-judge.
  const phraseRows = (entries, raw) => {
    const match = createIndexMatcher(entries)
    return phraseWinners(match('paper-x', { ...sample, raw, hash: hashPhraseBlock(raw) }).filter(row => match.phraseIds.has(row.entryId)))
      .map(row => [row.entryId, row.surface])
  }
  for (const [raw, was, now] of [
    ['Exams are a big deal.', ['w:a-big-deal', 'a big deal'], 'w:big-deal'],
    ["I'm not short of ideas.", ['w:be-short-of', "I'm not short of"], 'w:short-of'],
    ['Nobody is to blame for it.', ['w:be-to-blame', 'is to blame'], 'w:to-blame'],
  ]) {
    assert.deepEqual(phraseRows(unmarked, raw).find(([id]) => id === was[0]), was, raw)
    assert.deepEqual(phraseRows(real, raw), [[now, was[1]]], raw)
  }
  for (const [raw, want] of [
    ['They named me after my grandmother.', [['w:name-after', 'named me after']]],
    ['He has grown used to the noise.', [['w:be-used-to', 'grown used to']]],
    ["She wasn't used to it.", [['w:be-used-to', "wasn't used to"]]],
    ['It suits those used to the cold.', [['w:be-used-to', 'used to']]],
    // 下面三组：习惯于、过去常常、被用来（都不是）
    ['It suits people used to living alone.', [['w:be-used-to', 'used to']]],
    ['It suits people not used to noise.', [['w:be-used-to', 'used to']]],
    ['He is not used to people staring.', [['w:be-used-to', 'is not used to']]],
    ['He must be used to it.', [['w:be-used-to', 'be used to']]],
    ['I will never be used to it.', [['w:be-used-to', 'be used to']]],
    ['He was just too used to it.', [['w:be-used-to', 'used to']]],
    ['I am used to long walks.', [['w:be-used-to', 'am used to']]],
    ['They used to long for it.', [['w:used-to', 'used to']]],
    ['We used to cool it with ice.', [['w:used-to', 'used to']]],
    ['I used to slow down here.', [['w:used-to', 'used to']]],
    ['He never used to smoke.', [['w:used-to', 'used to']]],
    ['Many more used to live here.', [['w:used-to', 'used to']]],
    ['Far more used to be done by hand.', [['w:used-to', 'used to']]],
    ['It can be used to their advantage.', []],
    ['The knife is just not used to cut bread.', []],
    ['The water, not used to drink, was dirty.', []],
    ['It can be used to digitize photos.', []],
    ['It suits children not used to sharing.', [['w:be-used-to', 'used to']]],
    ['He is not as shy as he used to be.', [['w:used-to', 'used to']]],
    ['He used to skateboard here.', [['w:used-to', 'used to']]],
  ]) assert.deepEqual(phraseRows(real, raw).filter(([id]) => /used-to|name/u.test(id)), want, raw)
  // 第二笔（BUB-716）
  for (const [raw, want] of [
    ['She applied herself to the task.', [['w:apply-oneself', 'applied herself to']]],
    ['Always going for gold is tiring.', [['w:go-for-the-gold', 'going for gold']]],
    ['They went for the gold in Paris.', [['w:go-for-the-gold', 'went for the gold']]],
    ['She will go for gold rings.', []],
    // on one's side「支持某人」；侧卧、side table 不是
    ['My parents are always on my side.', [['w:be-on-ones-side', 'on my side']]],
    ['With luck on our side, we won.', [['w:be-on-ones-side', 'on our side']]],
    ['He knew she was on Tom’s side.', [['w:be-on-ones-side', 'was on Tom’s side']]],
    ['The bike was lying on its side.', []],
    ['She slept on her side.', []],
    ['The dog sank down on her side.', []],
    ['The phone sat on his side table.', []],
    ['The cat curled up on his side.', []],
    ['He was asleep on his side.', []],
    ['He was hit on his side.', []],
    ['He stayed on his side of the bed.', []],
    // by oneself 各人称一条
    ['He fixed it by himself.', [['w:by-oneself', 'by himself']]],
    ['Harmless by itself, it reacts fast.', [['w:by-oneself', 'by itself']]],
    ['They learn to grow by themselves.', [['w:by-oneself', 'by themselves']]],
    ['He hurt others and by himself was sad.', [['w:by-oneself', 'by himself']]],
    // help oneself (to sth)「自行取用」；帮助自己、忍不住不是
    ['Help yourself while I am out.', [['w:help-oneself-to-sth', 'Help yourself']]],
    ['Please help yourselves!', [['w:help-oneself-to-sth', 'help yourselves']]],
    ['He helped himself to some cake.', [['w:help-oneself-to-sth', 'helped himself to']]],
    ['Help yourself to water.', [['w:help-oneself-to-sth', 'Help yourself to']]],
    ['Help yourself to cake.', [['w:help-oneself-to-sth', 'Help yourself to']]],
    ['Help yourself to chicken.', [['w:help-oneself-to-sth', 'Help yourself to']]],
    ['Help yourself to ice cream.', [['w:help-oneself-to-sth', 'Help yourself to']]],
    ['Help yourself to breakfast.', [['w:help-oneself-to-sth', 'Help yourself to']]],
    ['He helped himself to lunch from the fridge.', [['w:help-oneself-to-sth', 'helped himself to']]],
    ['They helped themselves to free coffee.', [['w:help-oneself-to-sth', 'helped themselves to']]],
    ["Never help yourself to other people's food.", [['w:help-oneself-to-sth', 'help yourself to']]],
    ['Do not help yourself to food without asking.', [['w:help-oneself-to-sth', 'help yourself to']]],
    ["He couldn't help himself to more.", []],
    ['You cannot help yourself to get better.', []],
    ['It helps you help yourself to sleep.', []],
    ['We admire those who help themselves.', []],
    ["He couldn't help himself.", []],
    ["You can't help yourself.", []],
    ['It is a way to help yourself relax.', []],
    ['Read to help yourself to relax.', []],
    ['You can help yourself by reading more.', []],
    ['You will help yourself and others.', []],
  ]) assert.deepEqual(phraseRows(real, raw).filter(([id]) => /oneself|side|gold/u.test(id)), want, raw)
  // 两个词各用本义的不算短语；点餐问话整句一条（BUB-721）
  for (const [raw, want] of [
    ['For here or to go?', [['w:for-here-or-to-go', 'For here or to go']]],
    ['Is it here or to go?', [['w:for-here-or-to-go', 'here or to go']]],
    ['Are you ready to go?', []],
    ['He told me straight out that he was leaving.', [['w:straight-out', 'straight out']]],
    ['I asked her straight out.', [['w:straight-out', 'straight out']]],
    ['She got up and went straight out.', []],
    ['He said he ran straight out into the rain.', []],
    ['The town leads in rice farming.', []],
    ['Recent work on bees is promising.', []],
    ['They still work on the bridge.', [['w:work-on-sth', 'work on']]],
  ]) assert.deepEqual(phraseRows(real, raw).filter(([id]) => /for-here|straight-out|lead-in|work-on/u.test(id)), want, raw)
  // 被更长的写法抢走的、拆成单词会误解的（BUB-724）：看整句归哪条
  const realMatch = createIndexMatcher(real)
  const winners = raw => phraseWinners(realMatch('p', { raw, groupId: 'x', kind: 'paragraph', id: 'b', hash: hashPhraseBlock(raw) }).filter(row => realMatch.phraseIds.has(row.entryId))).map(row => row.entryId)
  for (const [raw, want] of [
    ['Can you help me out?', ['w:help-out']], ['Can you help me?', ['w:can-you-help-me']],
    ['He takes time off in June.', ['w:take-off']], ['Because of course they know.', ['w:of-course']],
    ["Let's go for a swim.", ['w:go-for']], ["Let's go home.", ['w:lets-go']],
    ['The light went on and off.', ['w:on-and-off']],
    ['He found a way out of it.', ['w:way-out']], ['Take football for instance.', ['w:take-for-example']],
    ["Golf isn't my cup of tea.", ['w:ones-cup-of-tea']], ['She drank her cup of tea.', []],
    ['Writing is about his bread and butter.', ['w:bread-and-butter']], ['We ate bread and butter.', []],
    ['The plan departs from tradition.', ['w:depart-from']], ['The train departs from Platform 2.', []],
    ['I was out of breath.', ['w:out-of-breath']], ['He never pulls his weight.', ['w:pull-ones-weight']],
    ['Profits are levelling out.', ['w:level-off']], ['Come to think of it, no.', ['w:come-to-think-of-it']],
    ['That is so kind of him.', []], ['It is kind of warm.', ['w:kind-of']], ['Life there is slow.', []],
    ['Traffic there is heavy.', []], ['A lot of kids there were tired.', ['w:a-lot-of']], ['In life there are no shortcuts.', ['w:there-be']],
    ['In the air there is a smell.', ['w:there-be']], ['For children there are games.', ['w:there-be']],
    ['Among the students there was a boy.', ['w:there-be']], ['In winter, traffic there is slow.', []],
    ['There were so many of them that we left.', ['w:there-be', 'w:so-that']], ['He is so fond of music that he sings.', ['w:so-that']],
    ['She felt so proud of him that she cried.', ['w:so-that']], ['He was so full of joy that he sang.', ['w:so-that']],
    ['So much of that work is new.', []],
    ['I work on Sundays.', []], ['They were wrapped up in their work.', ['w:wrapped-up-in']], ['She was wrapped up in her coat.', ['w:wrap-up']],
    ['The key in the lock is mine.', []], ['It took them over a day.', []], ['He read more about time.', []],
    ['She stood tall.', ['w:stand-tall']], ['The Milky Way is wide.', ['w:milky-way']], ['It is just so-so.', ['w:so-so']],
  ]) assert.deepEqual(winners(raw), want, raw)
  // 短的、容易误认的短语（BUB-735）：同一个写法，算和不算的句子成对看
  for (const [id, yes, no] of [
    ['the-minute', ['The minute she left, it rained.', 'From the minute I got home, I read.'], ['Wait a minute.', 'The minute hand moved.', 'At the minute of six he left.']],
    ['in-full', ['He paid in full.', 'The bill was paid in full last week.', 'She paid in full for it.'], ['The garden is in full bloom.', 'She is in full control.', 'It runs in full-screen mode.']],
    ['to-the-full', ['Live life to the fullest.'], ['It was punished to the full extent of the law.']],
    ['at-play', ['Other forces are at play.', 'Watch the children at play.', 'Factors at play include cost.', 'The forces at play make it hard.', 'Several factors at play here matter.'], ['He is good at play.', 'They met at play school.']],
    ['lean-in', ['She leaned in, then spoke.'], ['He leaned in the doorway.']],
    ['in-the-least', ['She did not care in the least about it.'], ['Magic hides in the least likely places.']],
    ['press-in', ['The walls pressed in around me.'], ['Press in the button.']],
    ['power-through', ['We powered through the last mile.', 'They were powering through the storm.'], ['He won power through hard work.', 'Winning power through effort is rare.', 'The engine is powered through a cable.']],
    ['a-matter-of', ['It took a matter of weeks.'], ['As a matter of fact, no.']],
    ['on-end', ['It rained for days on end.'], ['He stood the box on end.']],
    ['keep-sb-company', ['She kept him company.', 'I kept her company.'], ['He keeps the company going.', 'He kept his company small.', 'He keeps his company profitable.']],
    ['have-sb-covered', ['We have got you covered.'], ['He had her face covered with mud.']],
    ['as-as-possible', ['Come as quickly as possible.'], ['Do as much as possible.', 'Come as soon as possible.']],
    ['turn-the-corner', ["The country has turned a corner.", "The economy has turned the corner.", "The patient has turned the corner.", "Our business has turned a corner.", "The image of this ecosystem finally turns a corner."], ["The team bus turned the corner.", "A truck in the country turned a corner.", "The car turned a corner.", "He turned a corner on his bike.", "We turned a corner when the rain began.", "He turned the corner and stopped."]],
    ['turn-out', ["It turned out to be true.", "All turned out well.", "Everything turned out to our satisfaction.", "It turned out to a great surprise.", "It turned out to really matter.", "Hundreds turned out to the parade.", "Hundreds turned out to see him."], ["Some will turn out to their parents."]],
    ['come-over', ["Come over tonight.", "He came over last night.", "They came over last week to help.", "My uncle, whom I hadn't seen for years, came over.", "A strange feeling came over me last night."], ["How far it has come over the past ten years.", "Prices have come over the last few years."]],
    ['run-in', ['The police ran in three men.'], ['She ran in the rain.', 'The car ran in the race.']],
    ['all-over', ['He was wet all over.'], ['The dancers were all over 50.']],
    ['any-more', ["He doesn't live here any more."], ["I can't take any more planning."]],
    ['a-little', ["It is a little noisy.", "It was a little dark when we left.", "He was a little frightened by it.", "A little water helps.", "A little patience helps.", "A little practice helps.", "A little effort helps.", "A little help matters.", "A little kindness goes far.", "A little extra time helps.", "A little sunlight came in.", "Add a little color.", "They stood a little distance away.", "A little success helps.", "A little change can help.", "Give me a little detail.", "By adding a little chaos, we learn.", "Play a little background music."], ["Wait a little while.", "He told a little lie.", "A little dog barked.", "A little house stood there.", "A little bridge crosses the stream.", "A little robot helped.", "A little poem won.", "A little window opened.", "A little restaurant opened.", "A little wooden box lay there.", "A little red book lay there.", "A little notebook lay there.", "A little puppy ran.", "A little kitten slept.", "A little smile appeared.", "A little voice said no.", "A little stone fell.", "A little bag hung.", "A little story follows.", "A little secret came out.", "A little spider crawled.", "A little cup fell.", "A little local café opened."]],
    ['in-business', ['They are in business now.'], ['She has a degree in business.']],
    ['account-for', ['They account for half.'], ['Check your account for updates.']],
    ['come-through', ["The good news came through at work.", "She came through the experience stronger.", "His love of life came through in every word.", "Their divorce came through after years of work.", "The call came through during practice."], ["The change came through a school activity.", "This came through daily life.", "It came through her own role as a mother."]],
    ['set-to', ["They set to and cleaned the room.", "They set to with a will.", "The sun is set to rise."], ["The phone was set to silent mode."]],
    ['burn-out', ["You will burn yourself out.", "She burned out last year."], ["He burned the letters out of anger."]],
    ['grow-on', ["The place slowly grew on me, trees and all.", "Your land grew on me."], ["Moss was growing on her land."]],
    ['air-conditioned', ["Our bus was air conditioned.", "It is an air-conditioned room."], ["The air conditioning is on."]],
    ['talk-sb-into', ['He talked his mother into it.'], ['They talked business into the night.']],
    ['to-be-sure', ['To be sure, he is kind.'], ['I checked, just to be sure I was right.']],
    // 词条带连字符、卷子里分开写的（BUB-747）
    ['old-fashioned-phrase', ['I like old fashioned pens.'], ['An old man left.']],
    ['social-media-phrase', ['Social media is part of life.'], ['The social side of media work is hard.']],
    ['first-class-phrase', ['He always flies first class.', 'The first class ticket was dear.', 'It was a first class meal.'], ['We had our first class together on Monday.', 'When will she attend her first class?', 'It was a first class lesson.', 'We missed first class because the train was late.']],
    ['at-risk-phrase', ['Many species are at risk.'], ['Children at risk of hunger need help.', 'It was targeted at risk takers.']],
    ['on-the-job-phrase', ['She learned these skills on the job.'], ['You need to focus on the job in hand.', 'He stood on the job site.']],
    ['well-preserved-phrase', ['The well preserved temple is open.'], ['The forest must be well preserved.']],
    ['well-known-phrase', ['He is a well known author.'], ['It is well known for its food.']],
    ['head-first-phrase', ['He dived head first into the pool.'], ['He fell and hit his head first.', 'Head first to the library, then turn left.']],
    ['stay-at-home-phrase', ['He is a stay at home dad.'], ['Stay at home if you feel ill.']],
    ['on-screen-phrase', ['I saw him on screen yesterday.'], ['Kids spend hours on screen time.']],
    ['sea-level-phrase', ['It is above sea level.', 'Global Warming Causes Sea Level Rise'], ['Some Caspian Sea level decline is natural.']],
    ['year-long-phrase', ['He took a year long course.'], ['The course is one year long.', 'It is a year long and hard.', 'It lasted all year long.', 'This time next year long queues will form.', 'A year long ago he left.']],
    ['day-to-day-phrase', ['Prices change day to day.'], ['He changes from day to day.']],
    ['double-check-phrase', ['I double checked the address.'], ['The double doors were checked.']],
    ['bird-watching-phrase', ['We go bird watching every spring.'], ['There was a bird watching me from the tree.', 'They saw a bird watching over its nest.']],
    ['year-round-phrase', ['The park is open year round.', 'It rains all year round.'], ['She travels every year round the world.']],
    ['great-grandmother-phrase', ['My great grandmother was born in 1900.'], ['She is a great grandmother.']],
    ['best-preserved-phrase', ['It is the best preserved temple in China.'], ['Fish is best preserved in salt.']],
    ['decision-making-phrase', ['Good decision making takes time.'], ['It was a decision making everyone happy.']],
    ['award-winning-phrase', ['He is an award winning writer.'], ['The award winning her fame came later.']],
    ['word-for-word-phrase', ['She repeated it word for word.'], ['What is the French word for word?']],
    ['world-view-phrase', ['Our world view changes.', 'The world views of the two men differ.'], ['How the world views China matters.', 'The world views it as odd.']],
    ['long-lost-phrase', ['A long lost brother returned.'], ['He had long lost interest.', 'I long lost my keys.']],
    ['so-called-phrase', ['The so called expert lied.'], ['So called because of its color.', 'He was sick, so called the doctor.', 'He was busy so called me later.']],
    ['high-tech-phrase', ["That's pretty high tech."], ['I had an interview with Anderson High Tech.']],
    ['middle-class-phrase', ['The middle class grew.'], ["It's called Middle Class.", 'Middle Class.']],
    ['drawing-room', ['They sat in the drawing room.'], ['There is a drawing in the room.']],
    ['cash-up', ["I'll start cashing up.", 'It took an hour to cash up.', 'Help me cash up.'], ['Pay cash up front.', 'You can cash up to 500 dollars.', 'He paid in cash up to fifty dollars.']],
    // 缩写也认；aren't exactly sure 是「不确切知道」（BUB-747）
    ['not-exactly', ["It isn't exactly cheap.", 'My uncle wasn’t exactly pleased.', 'The plan didn’t exactly go well.', "I don't exactly love it.", 'Not exactly.'], ['We aren’t exactly sure why.', "She doesn't exactly know the way.", 'Don’t exactly copy the text.', 'I can’t remember exactly how it ended.']],
    // 每日判义查出的误配，按用法收紧（BUB-760）
    ['look-on', ['Passers-by looked on in silence.'], ['I still remember the proud looks on their faces.']],
    ['page-in', ['The system paged in the data.'], ['She lost two pages in the wind.']],
    ['meet-with', ['He met with the mayor.', 'After meeting with her boss, she left.'], ['She has a short meeting with the coach.']],
    ['break-in', ['Someone broke in last night.'], ['We chat during lunch break in the hall.']],
    ['best-part-of', ['It took the best part of an hour.'], ['What is the best part of the trip?']],
    ['feed-into', ['Small rivers feed into the lake.'], ['Our feeds into the app are full.']],
    ['work-on-sth', ['I am working on a new song.', 'She works on this project every day.'], ['He works on rainy days too.', 'Her latest work on birds is great.']],
    ['on-the-strength-of', ['He was hired on the strength of his record.'], ['The rating is based on the strength of the wind.']],
    ['drag-on', ['The meeting dragged on.'], ['He took a long drag on his pipe.']],
    ['rock-on', ['Rock on!'], ['There was rock on one side of the road.']],
    ['result-in', ['The storm resulted in floods.'], ['We found nine results in total.']],
    ['in-return', ['She gave him a book in return.'], ['Buy the return ticket in return trip form.']],
    ['live-for', ['He lives for music.'], ['They risked their lives for us.']],
    ['behind-the-scenes', ['She works behind the scenes of the show.'], ['I love the stories behind the scenes she draws.']],
    ['sign-in', ['Please sign in at the desk.'], ['There is a sign in the front yard.']],
    ['step-in', ['The teacher stepped in and helped.'], ['It is a small step in cutting waste.']],
    ['speed-up', ['The car speeds up quickly.'], ['The player allows speeds up to 3x.']],
    ['thanks-to', ['Thanks to her help, we won.'], ['He sent his warm thanks to the nurses.']],
    ['call-for', ['The plan calls for more money.'], ['May I take a call for a few minutes?']],
    ['step-on', ['Do not step on the grass.'], ['Watch your step on wet stairs.']],
    ['in-practice', ['In practice, it rarely works.'], ['She did well in practice tests.']],
    ['play-ball', ['The kids played ball outside.'], ['They like playing ball games.']],
    ['look-to', ['People look to science for answers.'], ['He looked to see if it was raining.']],
    ['be-to', ['The meeting is to be held on Friday.', 'You are to stay here.', 'A party which was to be held there was cancelled.', 'You are to decide how we begin.'], ['It shows how kind you are to small animals.', 'What most people want is to be loved.']],
    ['used-to', ['He used to pay in cash.', 'I used to live here.'], ['Log in with the email you used to register.']],
    ['get-to', ['How do I get to the station?', 'We got to see the show.'], ["I've really got to go now."]],
    ['mean-to', ["I didn't mean to hurt you.", 'What does it mean to you?', 'What does it mean to people?'], ['What does it mean to be brave?']],
    ['turn-to-sb-sth', ['She turned to her friends for help.'], ['He turned to depart at once.']],
    ['so-that-phrase', ['Speak up so that I can hear you.'], ['It has a lid, so that should help.', 'It hurt, so much so that he cried.']],
    ['go-for', ["Let's go for a walk.", "I'll go for the red one."], ['Where did you go for your holiday?']],
    ['at-last', ['At last, the rain stopped.'], ["I met her at last week's party."]],
    ['do-ones-best', ['I will do my best.'], ['I do my best work at night.']],
    ['get-about', ['He finds it hard to get about.'], ['We have got about ten minutes.']],
    ['down-to', ['We are down to our last coin.'], ['He rushed down to the beach.']],
    ['come-after', ['Happiness comes after hard work.'], ['I know coming after a busy day is hard.']],
    ['late-in-the-day', ['It is too late in the day to change the plan.'], ['She arrived late in the day.']],
    ['have-got', ['I have got a dog.', "You've got to go.", 'I have got back pain.', "I've got better things to do."], ['He has got lost again.', "I've got it!", 'He has got better at maths.']],
    ['for-all', ['For all his faults, I like him.'], ['It is hard for you, for me, for all of us.']],
    ['so-far', ['So far, so good.'], ['Why is our team so far behind?']],
    ['go-after', ['Go after your dreams.'], ['Where will you go after the show?']],
    ['start-on', ["Let's start on the painting now."], ['I start on the 21st.']],
    ['make-it', ['We made it!', "I can't make it tonight."], ['This is the machine that made it.', 'How did you make it?', 'They made it into a small farm.']],
    ['hold-it-together', ['She tried to hold it together.'], ['These are the nails that hold it together.']],
    ['stop-it', ['Stop it!'], ['No one could stop it.']],
    ['beat-it', ['Beat it!'], ['She got ill and beat it in two years.']],
    ['i-tell-you', ['It was hard, I tell you.'], ['Before I tell you about the plan, sit down.']],
    ['so-they-say', ['Money talks, or so they say.'], ['So they say even kids can do it.']],
    ['then-again', ['But then again, he may be right.'], ['He rang once, and then again.']],
    ['or-so', ['It took a week or so.'], ['All is fair, or so the saying goes.']],
    ['cant-wait', ["I can't wait to see you.", "She can't wait for the trip."], ["We can't wait for any latecomers."]],
    ['you-know', ['It is hard, you know.'], ['You know a lot about cats.']],
    ['must-not', ['You must not smoke here.'], ['You must not only read but also write.']],
    ['id-say', ["I'd say it costs ten dollars."], ["I feared that I'd say the wrong thing."]],
    ['its-a-pleasure', ["It's a pleasure!"], ["It's a pleasure to be here."]],
    ['what-about', ['What about a cup of tea?'], ['What about the old bridge impressed her?']],
    ['can-too', ['You can too.'], ['But can too much sugar hurt you?']],
    ['say-when', ['Say when!'], ['Did he say when he would call?']],
    ['you-dont-say', ["You don't say!"], ["When they greet you, you don't say, I'm sad."]],
    ['this-is-the-life', ['This is the life!'], ['This is the life story of a poet.']],
    ['like-that', ['Do not talk to me like that.', 'I treat everyone like that.'], ['I wonder why they like that song.']],
    ['me-too', ['Me too!'], ['It has fooled me too many times.']],
    ['let-sb-down', ['He let his friends down.'], ['Do not let your guard down.']],
    ['throw-back', ['She threw back her head.'], ['He threw it back into the river.']],
    ['think-about-as', ['Think about time as money.'], ["Let's think about what we did as a team."]],
    ['draw-sth-from-sth', ['She draws strength from her family.'], ['It draws our attention away from the road.']],
    ['put-out', ['They put out the fire.'], ['She tried to put it out of her mind.']],
    ['take-back', ['Take the book back.'], ['He took lessons back home.']],
    ['put-together', ['We put together a plan.'], ['Now put your hands together for the band.']],
    ['take-over', ['She took over the company.'], ['I will take tea over coffee any day.']],
    ['take-a-picture', ['He took a picture of me.', 'Take a picture to remember the day.'], ['She took my picture to space.']],
    ['drag-sb-down', ['Do not let him drag you down.'], ['He dragged the box down to the gate.']],
    ['cut-off', ['He cut off a branch.'], ['She cut two seconds off her time.']],
    ['not-until', ['Do not leave until he comes.'], ['Why not wait until spring?']],
    ['take-up', ['He took up painting.'], ['He will take your suitcase up now.']],
    ['prime-number', ['Seven is a prime number.'], ['She won the Prime Number Magazine prize.']],
    ['early-bird', ['The early bird catches the worm.'], ['The footprints were left by early birds.']],
    ['heavy-lifting', ['She did all the heavy lifting.'], ['He switches between heavy lifting and typing.']],
    ['family-tree', ['We drew a family tree.'], ['The bean family trees grow fast.']],
    ['join-in', ['Everyone joined in the game.'], ['He is joining in the same league as us.']],
    ['while-sth-away', ['We whiled away the afternoon.'], ['The shop is quiet, while steps away, crowds gather.']],
    ['the-instant', ['The instant he saw me, he ran.'], ['He sells the instant noodles.']],
    ['get-out-of', ['He got out of the car.'], ['The book is called Get Out Of Your Own Way.']],
    ['dirty-work', ['I always do the dirty work.'], ['They wear dirty work clothes.']],
    ['no-end', ['It pleased him no end.'], ['The offer has no end date.']],
    ['now-for', ['And now for the news.'], ['Enter now for a chance to win.']],
    ['fall-for-sb', ['He fell for her at once.'], ['Prices have fallen for years.']],
    ['hang-on', ['Hang on a minute.'], ['Pictures were hanging on walls.']],
    ['walk-on', ['He walked on in silence.'], ['What is the ground he was walking on?']],
    ['put-in', ['She put in a lot of effort.'], ['I was put in defense.']],
    ['let-in', ['Let me in!'], ['She was let in on the secret.']],
    ['fly-in', ['My aunt is flying in tomorrow.'], ['They were flying in complete darkness.']],
    ['ready-to-roll', ['We are ready to roll.'], ['He was ready to roll up his sleeves.']],
    ['get-up', ['I get up at six.'], ['It is hard to get up the hill.']],
    ['listen-in', ['He was listening in on our call.'], ['She could only listen in terror.']],
    ['hold-on', ['Hold on tight.'], ['What view does he hold on this issue?']],
    ['expand-on-sth', ['Can you expand on that point?'], ['The firm expanded on a global scale.']],
    ['work-through', ['We worked through the problem.'], ['She worked through the weekend.']],
    ['get-in', ['What time does the train get in?'], ['We were getting in line for lunch.']],
    ['attend-to-sb-sth', ['He attended to the patient.'], ['Some guests attended to share their ideas.']],
    ['fall-back', ['The army fell back.'], ['I could not fall back asleep.']],
    ['grow-on', ['The song grew on me.'], ['New leaves were growing on it.']],
    ['draw-on-sth', ['She drew on her experience.'], ['It is hard to draw on a moving bus.']],
    ['move-off', ['The bus moved off.'], ['Older students can move off campus.']],
    ['follow-the-crowd', ['Do not just follow the crowd.'], ['We followed the crowd toward the gate.']],
    ['for-free', ['I got it for free.'], ['The club has a room for free time.']],
    ['catch-on', ['The idea caught on fast.'], ['My sleeve got caught on my bag.']],
    ['be-known-for', ['He is known for his jokes.'], ['He lived here without being known for years.']],
    ['come-on', ['Come on, we will be late!', 'The street lights came on.'], ['The news came on the last day of school.']],
    ['in-depth', ['We studied it in depth.'], ['The pool is ten feet in depth.']],
    ['keep-at', ['Keep at it!'], ['What temperature should milk be kept at?']],
    ['be-made-for', ['They were made for each other.'], ['A quick exchange was made for a hat.']],
    ['later-on', ['Later on, he moved to Rome.', 'I met her later on in life.'], ['I saw it later on the drive.']],
    ['look-up-to', ['I look up to my father.'], ['She looked up to the top of the hill.']],
    ['apart-from', ['Apart from him, no one came.'], ['They live far apart from one another.']],
    ['run-out', ['Time is running out.', 'We ran out before noon.'], ['She screamed, ran out, and danced.']],
    ['see-things', ['You must be seeing things.'], ['It helps us see things differently.']],
    ['take-five', ["Let's take five."], ['They took five long walks.']],
    ['on-ones-own', ['He lives on his own.'], []],
    ['no-place', ['Hate has no place in our school.'], ['There is no place to rest here.']],
    ['make-with', ['The cake is made with butter.'], ['Payment can be made with a card.']],
    ['over-again', ['He read it over again.'], ['The dog was over again.']],
    ['run-down', ['The battery ran down.'], ['I ran down to my room.']],
    ['get-straight', ['Let me get straight what you mean.'], ['I got straight onto the bus.']],
    ['look-over', ['She looked over the report.'], ['Kids would look over the fence.']],
    ['act-on', ['He acted on her advice.'], ['They would act on hearing the bell.']],
    ['throw-in', ['They threw in a free gift.'], ['He was thrown in the opposite direction.']],
    ['know-of', ['Do you know of a good cafe?'], ['Little is known of its past.']],
    ['sit-right', ['That does not sit right with me.'], ['The price is sitting right around fifty.']],
    ['turn-over', ['He turned over the page.'], ['She turned over 90 kg of cloth.']],
    ['move-on', ['It is time to move on.'], ['My pen moved on the paper.']],
    ['fall-into-place', ['Everything fell into place.'], ['I pushed the bone back into place.']],
    ['into-place', ['Push the shelf into place.'], ['Everything fell into place.']],
    ['run-on', ['The car runs on gas.'], ['He likes running on rough paths.']],
    ['go-under', ['The ship went under.'], ['The church went under repair last year.']],
    ['run-across', ['I ran across an old friend.'], ['A thin crack ran across the cup.']],
    ['eat-out', ['We eat out every Friday.'], ['We are eating out of one bowl.']],
    ['live-on', ['His name will live on.', 'They live on rice.'], ['He reads books live on TikTok.']],
    ['tie-to', ['His pay is tied to sales.'], ['A note was tied to a rock.']],
    ['draw-into', ['I was drawn into the argument.'], ['We were drawn into a group with them.']],
    ['go-south', ['Then things went south.'], ['She told me to go south.']],
    ['in-and-out', ['People go in and out of the shop.'], ['Now breathe in and out.']],
    ['think-through', ['Think it through first.'], ['It covers abstract thinking through to motor skills.']],
    ['put-sb-through', ['He put her through a lot.'], ['They put a tube through the body.']],
    ['build-on', ['We must build on this success.'], ['The houses were built on the hillsides.']],
    ['day-or-night', ['Call me, day or night.'], ['You can buy one on the day or night of the show.']],
    ['round-table', ['They held a round table on trade.'], ['She sat at a small round table.']],
    ['believe-me', ['Believe me, it works.'], ['Maybe she would believe me.']],
    ['face-up-to-sth', ['He must face up to the truth.'], ['Place the card face up on the table.']],
    ['run-up', ['She ran up a huge bill.'], ['Trains are running up to twenty minutes late.']],
    ['pull-out', ['He pulled out a chair.'], ['He saw boats pulling skiers and kids playing out in the open.']],
    ['set-sb-up-for-sth', ['Good habits set you up for life.'], ['The tent can be set up for a party.']],
    ['set-up', ['The tent can be set up for a party.'], []],
    ['keep-sb-company', ['I kept my son company.', 'She was kept company by her dog.'], []],
    ['press-in', ['The cold pressed in as night fell.'], []],
    ['talk-ones-way-into', ['She talked her way into the show.'], ['She found a way into the show.']],
    ['talk-sb-out-of', ['They talked him out of quitting.'], []],
    ['play-into-sth', ['Many things play into this decision.'], ['They brought play into lessons.']],
    ['on-ones-own-terms', ["It is run on the village's own terms."], []],
    ['power-walk', ['He took off on a power walk.'], ['The power walks out of the room.']],
    ['have-sb-covered', ['You have got things covered.'], []],
    ['sit-for', [], ['Do not keep sitting for more than two hours.']],
    ['rabbit-hole', [], ['She fell down a rabbit hole into Wonderland.']],
    ['lie-to', [], ['He would lie to protect his friend.']],
    ['in-your-face', [], ['I can see it in your face.']],
    ['stand-on', [], ['He was standing on this high hill.']],
    ['watch-out', [], ['He likes to watch out the window.']],
    ['hold-in', [], ['It is small enough to hold in your hands.']],
    ['go-with', [], ['They kept the tradition going with their own guests.']],
    ['drop-into', [], ['The letter will drop into your mailbox.']],
    ['as-long-as', [], ["This rope isn't as long as the last one."]],
    ['walk-through', [], ['Walking through, guests can see the garden.']],
    ['play-the-game', [], ['How many players can play the game?']],
    ['take-on', ['They took the new project on last week.', 'My boss took me on in May.'], ['She took her first steps on what would become a long road.', 'He took a deep breath on what felt like the last step.', 'She took another look on what was once a farm.']],
    ['down-to', ['We narrowed the list down to three names.', 'Our success is down to hard work.', 'She checked it all, right down to the last button.'], ['She dragged the cardboard down to the corner.', 'He carried the box down to the basement.', 'They pushed the cart down to the river.', 'Dad brought the old chairs down to the garden.']],
    ['play-into-sth', ['That fear may play into the way people vote.', 'Many things can play into this decision.'], ['They played into the night.', 'The band can play into the night.', 'The match may play into extra time.']],
    ['used-to', ['My phone used to ring all day.', 'The old tools used to hang here.', 'Our dog used to bark at the moon.'], ['The bells were used to ring in the new year.', 'The hook used to hang coats is broken.', 'The rope used to hang the swing broke.', 'The hammer used to ring the bell is gone.', 'The noise used to scare birds is loud.']],
    // 动词和名词中间隔着词的、新报来的漏认（BUB-760）
    ['cast-light-on', ['The study casts new light on sleep.'], []],
    ['have-an-accident', ['My aunt had a serious accident last year.'], []],
    ['have-an-eye-for', ['She has a sharp eye for colour.'], ['He has a blue eye for a button.']],
    ['keep-fit', ['I swim to keep physically fit.'], ['Will the box keep it fit for use?']],
    ['take-a-rest', ['You should take a good rest.'], ['I will take the rest of the day off.']],
    ['take-a-tour', ['We took a guided tour of the castle.'], []],
    ['take-a-turn', ['The story took an unexpected turn.'], ['Take a right turn at the bank.', 'She took the wrong turn.']],
    ['make-history', ['The team made sporting history last night.'], ['What made this history lesson fun?']],
    ['take-responsibility', ['You must take full responsibility for it.'], []],
    ['go-wrong', ['The plan went terribly wrong.'], ["You won't go too far wrong with it."]],
    ['open-the-door', ['The course opened many doors for her.'], []],
    ['feel-like', ['It feels more like a holiday than work.'], []],
    ['look-like', ['He looks exactly like his father.', "It doesn't look anything like a cat."], []],
    ['bear-with-sb', ['Please bear with me while I find it.', 'Could you bear with us for a moment?'], ['She saw a bear with a red hat.', 'He gave the bear with him a hug.']],
    ['let-down-ones-guard', ['Never let your guard down.', 'He slowly dropped his guard.'], ['The guard let down the bridge.']],
    ['keep-ones-guard-up', ['Keep your guard up at night.'], []],
    ['on-the-way-out', ['Paper maps are on the way out.'], ['She stopped on the way out of the shop.']],
    ['blow-sb-away', ['The wind blew away the leaves.'], []],
    ['not-exactly', ['It is not exactly cheap.'], ['I am not exactly sure.', 'He does not exactly know why.']],
    ['so-called-phrase', ['His so called friends all left.', 'The so called expert was wrong.'], ['Snow peas are so called because of the frost on them.', 'The hill was so called after a queen.', 'I do not know why it is so called.']],
    ['work-on-sth', ['She has to work on her spelling.', 'They worked on the plan all night.', 'When that’s done, work on the next step.', 'What do you work on every day?', 'How did the scientist work on it?', 'He did work on it.', 'I don’t want to work on this alone.'], ['They did great work on eye care.', 'She is doing careful work on old maps.', 'He has done useful work on eye care.', 'He has done __45__ work on eye care.', 'We need a lot of work on this road.']],
    ['call-for', ['They are calling for change.', 'The plan calls for more money.'], ['I am calling for information on the summer course.', 'She called for an appointment with the doctor.']],
    ['in-terms', ['In simple terms, it is a kind of fish.'], ['There are differences in terms for colour across languages.']],
    ['lie-in', ['The answer may lie in our habits.', 'I love to lie in until noon.'], ['She felt cold while lying in the machine.', 'He was lying in a small tent.']],
    ['play-ones-part', ['Everyone should play their part in saving water.'], ['The actor fell ill, so I had to play his part.']],
    // 名词后面碰巧跟着介词、动词自己带地点的（BUB-777）
    ['pay-for', ['Most of us pay for our own lunch.', 'What kind of people pay for this?'], ['He asked about the rate of pay for night work.']],
    ['look-for', ['Some of us look for new jobs.', 'What do most of you look for?'], []],
    ['work-on-sth', ['Many of them work on their spelling.'], ['It took a lot of work on the roof.']],
    ['step-into', ['She steps into the room.', 'He turned and stepped into the light.'], ['They broke the hard steps into easy ones.']],
    ['no-matter', ['It is safe, no matter how you use it.'], ['She had no money, no matter and no time.']],
    ['lie-in', ['The answer lies in the center of the brain.', 'Its strength lies in its people.', 'The real charm lies in the middle section.', 'The heart of the matter lies in the center of the debate.'], ['The hotel lies in the center of town.', 'The town lies in the north of the country.', 'The village lay in ruins.']],
    ['rest-on-sth', ['The book was resting on her knees.', 'Resting on the desk, the lamp gave a soft light.', 'He sat back, resting on his elbows.', 'Their hopes rest on this plan.', 'The future of these animals rests on our choices.', 'The survival of the birds rests on what we do next.', 'The fate of the wild lions rests on us.'], ['A small bird was resting on a branch.', 'A group of birds rested on the roof.', 'Two seals were resting on the rocks.', 'After a long climb, resting on a rock, we shared some bread.']],
    ['fit-into', ['The box fits into the car.'], ['Every piece fitted into place.']],
    ['draw-up', ['They drew up a plan for the water park.'], ['The stems draw up water at night.']],
    ['flip-phone', ['She bought a flip phone.', 'We used flip (翻盖) phones then.'], []],
    // 过去式和原形一样的动词，单数主语后面也认（BUB-760）
    ['set-back', ['The storm set back the project by a month.'], []], ['set-fire-to', ['A spark set fire to the barn.'], []], ['put-to-sleep', ['The story put to sleep the whole class.'], []],
    ['cut-short', ['The rain cut short our walk.'], []], ['burst-with', ['The garden burst with colour.'], []], ['cut-across', ['The boy cut across the field.'], []], ['cut-back', ['The company cut back on travel.'], []],
    ['set-off', ['The driver set off at dawn.'], []], ['set-up', ['The school set up a new club.'], []], ['hit-on', ['The girl hit on a clever plan.'], []],
    ['cast-light-on', ['The report cast light on the problem.', 'The report cast some light on the problem.', 'The new book cast more light on the problem.', 'Her letters cast further light on the problem.', 'The test cast little light on the problem.', 'His talk cast much light on the problem.', 'The film cast any light on the problem.', 'The trial cast no light on the problem.', 'This study cast additional light on the problem.', 'A second find cast fresh light on the problem.', 'The old map cast new light on the problem.'], ['The lamp cast a soft light on the table.', 'The moon cast a pale light on the snow.', 'The fire cast some warm light on her face.', 'The fire cast its light on the wall.']],
    ['take-a-tour', ['We took a short tour of the campus.'], ['I have to take a Chinese tour group to Rome.']],
    ['have-an-accident', ['He had a nasty accident in January.'], ['The office had another accident report that day.']],
    ['let-down-ones-guard', ['She lowered her guard after a while.'], ['He lowered his guard dog to the ground.']],
    ['take-a-turn', ['His life took a sharp turn after that.'], ['The car took a sharp turn and hit a tree.', 'The bus took a sudden turn at the corner.']],
    ['make-history', ['The women made sporting history in Paris.'], ['The game made world history easier to learn.', 'She made ancient history come alive.']],
    ['take-responsibility', ['Drivers must take full responsibility for their cars.'], []],
    ['keep-fit', ['Walking keeps you fit.', 'The daily swim kept him fit.', 'She keeps herself fit by cycling.'], ['The clamp keeps it fit for use.']],
    ['go-wrong', [], ['He went completely wrong way round.']],
  ]) for (const [list, want] of [[yes, true], [no, false]]) for (const raw of list) assert.equal(winners(raw).includes(`w:${id}`), want, `${id}: ${raw}`)
  { // one's 这个空位填的 own 也算「中间的词」（go one's own way，BUB-735）
    const items = ['go', 'your', 'own', 'way', '.'].map(word => ({ word }))
    const fits = rule => contextFits([rule], items, [0, 1, 2, 3], { verbs: new Set(), sForms: new Set(), participles: new Set(), plurals: new Set(), inflected: new Set() })
    assert.equal(fits({ notInside: ['own'] }), false)
    assert.equal(fits({ notInside: ['way'] }), true)
  }
  // 语法填空：括号里的动词和后面的小品词、固定名词合成短语（gap-tokens-2）
  const filled = raw => phraseWinners(realMatch('p', { raw, groupId: 'group:p:grammar-fill', kind: 'paragraph', id: 'b', hash: hashPhraseBlock(raw) }).filter(row => realMatch.phraseIds.has(row.entryId))).map(row => [row.entryId, row.parts?.length ?? 1])
  for (const [raw, want] of [
    ['The plan __57__ (carry) out last year.', [['w:carry-out', 2]]], ['The show __57__ (take) place in May.', [['w:take-place', 2]]],
    ['They __57__ (engage) in the work.', [['w:engage-in-sth', 2]]], ['The show __57__ (hold) in Rome.', []], ['The hall __57__ (turn) into a museum.', [['w:turn-into', 2]]],
    ['The ties __57__ (tie) to endure.', []], ['The rooms __57__ (close) to the public.', []], ['He was taken __57__ account of.', []],
  ]) assert.deepEqual(filled(raw), want, raw)
  // 完形选项只印 used to：填进空里看，够不上「习惯于」的归 used to（过去常常）。空前空后只给标了 pattern.gap 的短语看。
  for (const [text, want] of [
    ['I became so __45__ pressing flowers.', 'w:be-used-to'], ['He sat down and __45__ the game.', 'w:be-used-to'], ['She has grown __45__ it.', 'w:be-used-to'],
    ['I am __45__ the noise.', 'w:be-used-to'], ['I was so ____45____ the noise.', 'w:be-used-to'], ['We are not __45__ such food.', 'w:be-used-to'], ['They were __45__ working hard.', 'w:be-used-to'],
    ['We __45__ play here. It was fun.', 'w:used-to'], ['My father __45__ live there.', 'w:used-to'], ['Go now. __45__', 'w:used-to'],
  ]) {
    const cloze = { paperId: 'paper-gap', groups: [{ groupId: 'group:gap:cloze', passage: { paragraphs: [{ paragraphId: 'p', text }] },
      questions: [{ number: 45, options: [{ label: 'A', content: 'used to' }, { label: 'B', content: 'good at' }] }] }] }
    const block = Object.values(blocksOf(cloze)).find(item => item.kind === 'option' && item.raw === 'used to')
    const match = createIndexMatcher(real)
    assert.deepEqual(phraseWinners(match('paper-gap', block).filter(row => match.phraseIds.has(row.entryId))).map(row => row.entryId), [want], text)
  }
  const realKeys = matchKeysFor(real)
  for (const [from, { to, match = false }] of Object.entries(redirects)) {
    assert.equal(realKeys.has(from), match, `${from}: a match key only when its spellings still match`)
    if (!match) continue
    assert(real.get(from).kind === 'phrase' && real.get(to).kind === 'phrase', `${from}: match is for phrases`)
    const plain = new Map([...real].map(([id, entry]) => [id, id === from ? { ...entry, redirectTo: undefined, redirectMatch: undefined } : entry]))
    assert.notEqual(matchKeysFor(plain).get(from).fp, realKeys.get(from).fp, `${from}: merging changes its fingerprint, so its papers are matched again`)
  }
  // Lookup (search / find / findId) lands on the kept entry, never on a redirected one (BUB-512).
  const otter = openOtterDictionary(path.resolve(import.meta.dirname, '..'))
  for (const [query, kept] of [['how about doing', 'w:how-about-sth'], ['be based on', 'w:base-on'], ['little ones', 'w:little-one'],
    ['bring sth to life', 'w:bring-to-life']]) {
    const found = otter.search(query, null)
    assert.equal(found?.entryId, kept, `search ${query}: ${JSON.stringify(found)}`)
    assert(!found.alternatives.some(item => redirects[item.entryId] || item.entryId === kept), `search ${query} alternatives: ${JSON.stringify(found)}`)
  }
  // The shared resolver (user data read paths): old entry → kept, old sense → rehome target, others as they are.
  const resolver = createEntryRedirects()
  assert.equal(resolver.entry('w:used-to-do'), 'w:used-to')
  assert.equal(resolver.entry('w:used-to'), 'w:used-to')
  assert.deepEqual(resolver.sense('w:used-to-do#s1'), { senseId: 'w:used-to#s1', entryId: 'w:used-to', moved: true })
  assert.deepEqual(resolver.sense('w:used-to#s1'), { senseId: 'w:used-to#s1', entryId: 'w:used-to', moved: false })
  assert.deepEqual(resolver.sense('w:used-to-do#s-unknown'), { senseId: null, entryId: 'w:used-to', moved: true }, 'no rehome target: shown by entry')
  // Withdrawn senses (moves, BUB-561): the target may be in another entry; null = shown by the entry, no sense.
  for (const [from, to] of Object.entries(moves)) {
    const own = from.split('#')[0]
    assert.deepEqual(resolver.sense(from), { senseId: to, entryId: to === null ? own : to.split('#')[0], moved: true }, from)
    const judged = otter.judgedSense(own, from)
    assert.equal(judged.moved, true)
    assert.equal(judged.entry.entryId, to === null ? own : to.split('#')[0], from)
    assert.equal(judged.sense?.senseId ?? null, to, `${from}: the judged sense a reader shows`)
  }
  // A git shard row of a merged entry whose sense has no rehome target would vanish from lookups (findPhrases
  // drops it): none may exist; send such a sense to the sense judge before listing it as notMoved.
  const occurrenceDir = path.join(dataDir, 'occurrences')
  for (const name of readdirSync(occurrenceDir).filter(file => file.endsWith('.ndjson'))) {
    for (const line of readFileSync(path.join(occurrenceDir, name), 'utf8').split('\n')) {
      if (!line.includes('"entryId":"w:') || !line.trim()) continue
      const row = JSON.parse(line)
      if (redirects[row.entryId] && row.senseId && !redirects[row.entryId].requeue?.includes(row.senseId)) assert(resolver.sense(row.senseId).senseId, `${name}: ${row.senseId} has no rehome target`)
    }
  }
  // entryById: an old id gives the kept entry marked redirectedFrom; the kept entry lists the old headwords
  // (「也写作」); the board / worker projection list leaves the old entries out.
  const viaOld = otter.entryById('w:be-based-on')
  assert.equal(viaOld.entryId, 'w:base-on')
  assert.equal(viaOld.redirectedFrom, 'w:be-based-on')
  assert.equal(otter.entryById('w:base-on').redirectedFrom, undefined, 'the cached kept entry is not marked')
  assert(otter.entryById('w:base-on').mergedHeadwords.includes('be based on sth'), JSON.stringify(otter.entryById('w:base-on').mergedHeadwords))
  assert(otter.isRedirected('w:be-based-on') && !otter.isRedirected('w:base-on'), 'the board leaves redirected entries out')
  // The git shards still hold rows of merged entries (lookups on papers before the index is ready): they
  // locate by the old entry's spelling and come back as the kept entry with the rehomed sense.
  const usedToText = "When he stood in front of the house where he grew up as a child, he saw a lady standing in the entrance. \"There’s something about me,\" he thought – and it took him a few seconds but he finally remembered what she used to look like."
  const usedToAt = usedToText.indexOf('used to look')
  const usedToHits = otter.findPhrases('paper-gaokao-2021-zhejiang-jan', { groupId: 'group:paper-gaokao-2021-zhejiang-jan:reading-a',
    text: usedToText, leaves: [{ kind: 'paragraph', id: 'block:paper-gaokao-2021-zhejiang-jan:reading-a:5', start: 0, end: usedToText.length }] },
  { start: usedToAt, end: usedToAt + 7 }, null).map(hit => [hit.entry.entryId, hit.sense.senseId])
  assert.deepEqual(usedToHits, [['w:used-to', 'w:used-to#s1']], JSON.stringify(usedToHits))
  for (const from of Object.keys(redirects)) {
    const { headword } = JSON.parse(readFileSync(path.join(dataDir, 'entries', `${from.replace(':', '-')}.json`), 'utf8'))
    assert.equal(otter.entryById(from)?.entryId, redirects[from].to, `entryById(${from})`)
    assert(!redirects[otter.findId(headword)], `findId(${headword}) skips the redirected ${from}`)
    const found = otter.search(headword, null)
    assert(found && ![found.entryId, ...found.alternatives.map(item => item.entryId)].some(id => redirects[id]), `search ${headword}: ${JSON.stringify(found)}`)
  }
  const soThat = real.get('w:so-that')
  const untagged = new Map([['w:so-that', { ...soThat, forms: soThat.forms.map(form => ({ ...form, tags: [] })) }]])
  const tagged = matchKeysFor(new Map([['w:so-that', soThat]])).get('w:so-that')
  assert.notEqual(tagged.fp, matchKeysFor(untagged).get('w:so-that').fp, 'tagging a form parts-only changes the fingerprint')
  const formless = matchKeysFor(new Map([['w:so-that', { ...soThat, forms: [] }]])).get('w:so-that')
  assert.deepEqual(tagged.keys, formless.keys, 'a parts-only form adds no match keys')
  // pattern.followedBy 改匹配结果，要进指纹，不然上线后没有卷重建（that is 12-16 生产实测）。
  const thatIsEntry = real.get('w:that-is')
  const bare = { ...thatIsEntry, pattern: { ...thatIsEntry.pattern, followedBy: undefined } }
  assert.notEqual(matchKeysFor(new Map([['w:that-is', thatIsEntry]])).get('w:that-is').fp,
    matchKeysFor(new Map([['w:that-is', bare]])).get('w:that-is').fp, 'pattern.followedBy changes the fingerprint')
  verifyMatcherFieldsFingerprinted(real)
  assert.deepEqual(matchedBlock.value.strays, built.value('paper-x', merged).strays)
  console.log('ok otter matcher: textbook bold words indexed, unlisted words lookup-only, yiwuLists match the 2022 list, junior textbook lists match the entries')
}

const directory = realpathSync(mkdtempSync(path.join(tmpdir(), 'eqb-otter-index-')))
const word = (headword, forms = [], extra = {}) => [`w:${headword}`, { entryId: `w:${headword}`, kind: 'word', headword,
  variants: [], forms: forms.map(form => ({ form, tags: [] })), lists: ['3000'], pattern: null, version: 1, ...extra }]
const entries = new Map([
  word('address', ['addresses', 'addressed']),
  word('leave', ['leaves', 'left']),
  word('leaf', ['leaves']),
  word('observe', ['observed']),
  word('observation'),
  word('the'),
  ['w:look-forward-to', { entryId: 'w:look-forward-to', kind: 'phrase', headword: 'look forward to', variants: [],
    forms: [], lists: [], pattern: null, version: 1 }],
])
entries.sharedForms = { left: ['w:left', 'w:leave'] }
entries.set('w:left', { entryId: 'w:left', kind: 'word', headword: 'left', variants: [], forms: [], lists: ['3000'], pattern: null, version: 1 })
const match = createIndexMatcher(entries)
const paperFor = (paperId, { visibility = 'public', tier = 'gaokao', text = null, version = 'v1', answer = 'observation' } = {}) => ({
  paperId, title: `${paperId} 英语`, versionName: version, publicationDigest: `sha256:${paperId}:${version}`, visibility, tier,
  year: tier === 'gaokao' ? 2025 : 2026,
  groups: [
    { groupId: `group:${paperId}:reading-a`, groupType: 'reading',
      passage: { paragraphs: [
        { paragraphId: `block:${paperId}:reading-a:1`, text: text ?? 'We must address the leaves. I look forward to it.' },
        { paragraphId: `block:${paperId}:reading-a:2`, text: 'The “café” addressed the problem — then left.' },
      ] },
      questions: [{ questionId: `question:${paperId}:21`, number: 21, stem: 'What did the café address?',
        options: [{ label: 'A', text: 'The leaves.' }, { label: 'B', text: 'The problem.' }], answer: 'B' }] },
    { groupId: `group:${paperId}:grammar-fill`, groupType: 'grammar-fill',
      passage: { paragraphs: [{ paragraphId: `block:${paperId}:grammar-fill:1`, text: 'Scientists __56__ (observe) the sky.' }] },
      questions: [{ questionId: `question:${paperId}:56`, number: 56, stem: '', options: [], answer }] },
    { groupId: `group:${paperId}:listening.long-form`, groupType: 'listening',
      questions: [{ questionId: 'question:listening:8', number: 8, stem: 'Who will address the class?',
        options: [{ label: 'A', text: 'A teacher.' }], answer: 'A' }] },
  ],
  listeningAnalysis: { paperId, materials: { 'segment-8': { questionIds: ['question:listening:8'],
    sentences: [{ id: 's1', en: 'M: I will address the class tomorrow.' }] } } },
})

try {
  // ---- pure helpers ----
  assert.equal(groupTypeOf({ groupId: 'group:p:grammar-fill' }), 'grammarFill')
  assert.equal(groupTypeOf({ groupId: 'group:p:listening.short-dialogue' }), 'listening')
  assert.equal(groupTypeOf({ groupId: 'group:p:writing-short-error-correction' }), 'errorCorrection')
  assert.equal(groupTypeOf({ groupId: 'group-2024-jslk-seven-choices', groupType: 'seven-choices' }), 'sevenChoices')
  assert.equal(paperYearOf('paper-gaokao-2023-i', ''), 2023)
  assert.equal(paperYearOf('paper-960d0f8d', '2025届高三一模'), 2025)
  assert.equal(paperYearOf('paper-x', 'x', 2024), 2024)
  assert.equal(sentenceTextSha('abc'), 'ba7816bf8f01cfea')

  // ---- offsets agree with the lookup path (readOtterOccurrence) ----
  const built = buildPaperIndex(paperFor('paper-gaokao-2025-otter'), { match })
  const second = built.blocks.find(block => block.paragraphId === 'block:paper-gaokao-2025-otter:reading-a:2')
  const addressed = built.rows.find(row => row.blockKey === second.blockKey && row.surface === 'addressed')
  const at = second.text.indexOf('addressed')
  const stream = { text: second.text, leaves: [{ kind: 'paragraph', id: second.paragraphId, start: 0, end: second.text.length }] }
  const looked = readOtterOccurrence(stream, { start: at, end: at + 'addressed'.length })
  const lookStart = [...looked.sentence.slice(0, looked.start).trimStart()].length
  assert.deepEqual([addressed.sentence, addressed.start, addressed.end], [looked.sentenceNumber, lookStart, lookStart + 9],
    'index offsets equal the lookup path offsets (sentence from 1, code points within the sentence)')
  assert.equal(addressed.sentenceStart, 0)
  const leaves = built.rows.filter(row => row.surface === 'leaves' && row.blockKey.includes('paragraph'))
  assert.deepEqual(leaves.map(row => [row.entryId, row.ambiguous]).sort(), [['w:leaf', true], ['w:leave', true]],
    'a form shared by two entries keeps both candidates, flagged')
  assert(built.rows.some(row => row.entryId === 'w:look-forward-to' && row.surface === 'look forward to'))
  assert.deepEqual(built.rows.filter(row => row.surface === 'left').map(row => [row.entryId, row.ambiguous]).sort(),
    [['w:leave', true], ['w:left', true]], 'a shared form gives every listed entry as a candidate')
  assert(built.blocks.some(block => block.blockKind === 'answer' && block.text === 'observation'))
  assert.equal(built.blocks.find(block => block.optionLabel === 'B' && block.questionId?.endsWith(':21')).isCorrect, true)
  // 语法填空含空句（gap-tokens-1，规划 12-19）：空和括号提示词不是词，其余照常建行。
  const fillRows = built.rows.filter(row => row.blockKey.includes('grammar-fill') && row.blockKey.includes('paragraph'))
  assert.deepEqual(fillRows.map(row => row.surface), ['the'],
    'a grammar-fill sentence with a gap is indexed, without the gap and the hint (observe)')
  const transcript = built.blocks.find(block => block.blockKind === 'transcript')
  assert.deepEqual([transcript.groupId, transcript.groupType, transcript.paragraphId, transcript.sourceSentenceId, transcript.sourceTextSha],
    ['group:paper-gaokao-2025-otter:listening.long-form', 'listening', 'segment-8', 's1', sentenceTextSha('M: I will address the class tomorrow.')])
  assert(built.strays.some(stray => stray.fold === 'must'), 'words no entry knows are kept as strays')
  console.log('ok otter index rows: lookup offsets, ambiguous candidates, phrases, answers, transcript, strays')

  // ---- store, viewer filters, annotations, incremental stats ----
  const file = path.join(directory, 'otter.sqlite')
  assert.equal(openOtterIndex({ filePath: file, readOnly: true }).ready, false, 'missing file reads as not ready')
  const index = openOtterIndex({ filePath: file, now: () => Date.UTC(2026, 11, 10) })
  index.syncEntries(entries)
  // A legacy annotation from git (no block hash) applies only while the surface still matches.
  index.writeSenseAnnotations([
    { paperId: 'paper-gaokao-2025-otter', groupId: 'group:paper-gaokao-2025-otter:reading-a',
      locator: 'block:paper-gaokao-2025-otter:reading-a:2', sentence: addressed.sentence, start: addressed.start,
      end: addressed.end, entryId: 'w:address', senseId: 'w:address#s2', surface: 'addressed' },
  ], { source: 'legacy', recompute: false })
  const options = { match, matcherVersion: 'test-1' }
  indexPaper(index, paperFor('paper-gaokao-2025-otter'), options)
  indexPaper(index, paperFor('paper-mock-otter-staff', { visibility: 'staff', tier: 'mock' }), options)
  index.setMeta('index_enabled', '1')
  assert.equal(index.ready, true)

  const publicView = index.listPaperOccurrences('paper-gaokao-2025-otter', {})
  const settled = publicView.rows.find(row => row.surface === 'addressed')
  assert.deepEqual([settled.senseId, settled.senseSource], ['w:address#s2', 'legacy'], 'saved annotation applied by anchor')
  assert(!publicView.rows.some(row => row.role === 'answer'), 'answer rows hidden without answer access')
  assert(publicView.rows.every(row => row.isCorrect === null), 'correct options hidden without answer access')
  assert(!publicView.blocks.some(block => block.blockKind === 'answer'))
  const strays = index.listPaperStrays('paper-gaokao-2025-otter', {})
  assert(strays.some(stray => stray.fold === 'must' && stray.role === 'passage' && stray.paragraphId))
  assert.equal(index.listPaperStrays('paper-mock-otter-staff', {}), null)
  const generation = index.generation
  index.removePaper('paper-none')
  assert(index.generation > generation, 'every write bumps the generation')
  const withAnswers = index.listPaperOccurrences('paper-gaokao-2025-otter', { viewer: { answers: true } })
  assert(withAnswers.rows.some(row => row.role === 'answer' && row.entryId === 'w:observation'))
  assert(withAnswers.rows.some(row => row.isCorrect === true && row.optionLabel === 'B'))
  assert.equal(index.listPaperOccurrences('paper-mock-otter-staff', {}), null, 'staff paper hidden from public')
  assert(index.listPaperOccurrences('paper-mock-otter-staff', { viewer: { staff: true } }))
  // One place at a time (BUB-587): the same blocks and rows as the whole read, hidden from the same readers.
  for (const viewer of [undefined, { answers: true }]) {
    const whole = index.listPaperOccurrences('paper-gaokao-2025-otter', { viewer })
    // 本卷词汇分步读同一份：库在头一步里读完，后面几步只整理。
    const steps = index.listPaperOccurrencesSteps('paper-gaokao-2025-otter', { viewer, strays: true })
    let step = steps.next()
    assert.equal(step.done, false, 'the rows are arranged after a yield')
    while (!step.done) step = steps.next()
    assert.deepEqual(step.value, { ...whole, strays: index.listPaperStrays('paper-gaokao-2025-otter', { viewer }) }, 'in steps: the same rows, blocks and stray words')
    assert.deepEqual(index.listPaperBlocks('paper-gaokao-2025-otter', { viewer }), whole.blocks)
    for (const { blockKey } of withAnswers.blocks) {
      assert.deepEqual(index.listBlockOccurrences('paper-gaokao-2025-otter', blockKey, { viewer }),
        whole.rows.filter(row => row.blockKey === blockKey), `rows of ${blockKey}`)
    }
  }
  assert.equal(index.listPaperBlocks('paper-mock-otter-staff', {}), null)
  assert.equal(index.listBlockOccurrences('paper-mock-otter-staff', settled.blockKey, {}), null)
  assert.equal(index.getSentence('paper-gaokao-2025-otter', settled.blockKey, settled.sentence), 'The “café” addressed the problem — then left.')
  assert.equal(index.getSentence('paper-mock-otter-staff', settled.blockKey.replace('gaokao-2025', 'mock'), 1), null)

  // Answer isolation: answer blocks, their strays and sentences stay hidden without answer access.
  indexPaper(index, paperFor('paper-answer-otter', { answer: 'zorbling' }), options)
  const answerRow = index.listPaperOccurrences('paper-answer-otter', { viewer: { answers: true } }).blocks
    .find(block => block.blockKind === 'answer')
  assert(answerRow, 'answer block present for answer viewers')
  assert.equal(index.getSentence('paper-answer-otter', answerRow.blockKey, 1), null, 'answer sentence hidden')
  assert.equal(index.getSentence('paper-answer-otter', answerRow.blockKey, 1, { viewer: { answers: true } }), 'zorbling')
  assert(!index.listPaperStrays('paper-answer-otter', {}).some(stray => stray.role === 'answer' || stray.fold === 'zorbling'),
    'answer strays hidden')
  assert(index.listPaperStrays('paper-answer-otter', { viewer: { answers: true } }).some(stray => stray.role === 'answer' && stray.fold === 'zorbling'))
  index.removePaper('paper-answer-otter')

  // A shared option bank is one block; an older annotation naming it per question still applies.
  const bankPaper = paperFor('paper-bank-otter')
  bankPaper.groups.push({ groupId: 'group:paper-bank-otter:seven-choices', groupType: 'seven-choices',
    passage: { paragraphs: [{ paragraphId: 'block:paper-bank-otter:seven-choices:1', text: 'Fine.' }] },
    optionBank: [{ label: 'A', text: 'They observed the sky.' }],
    questions: [36, 37].map(number => ({ questionId: `question:paper-bank-otter:${number}`, number, stem: '', options: [], answer: 'A' })) })
  const bankWrite = index.writeSenseAnnotations([{ paperId: 'paper-bank-otter', groupId: 'group:paper-bank-otter:seven-choices',
    locator: 'question:paper-bank-otter:37#option=A', sentence: 1, start: 5, end: 13, entryId: 'w:observe',
    senseId: 'w:observe#s1', surface: 'observed' }], { source: 'legacy', recompute: false })
  assert.equal(bankWrite.accepted, 1)
  indexPaper(index, bankPaper, options)
  const bankRow = index.listPaperOccurrences('paper-bank-otter', {}).rows.find(row => row.surface === 'observed')
  assert.equal(bankRow.optionLabel, 'A')
  assert.deepEqual([bankRow.senseId, bankRow.senseSource], ['w:observe#s1', 'legacy'], 'bank annotation applied through its question alias')
  index.removePaper('paper-bank-otter')

  const stats = viewer => index.entryStats(['w:address', 'w:leave', 'w:observation'], { viewer })
  const publicStats = stats(undefined)
  // address: paragraph 1 ("address"), paragraph 2 ("addressed"), stem 21, transcript; the listening stem too.
  assert.equal(publicStats['w:address'].gaokao, 5)
  assert.equal(publicStats['w:address'].mock, 0, 'staff paper not counted for the public')
  // The staff mock paper repeats the real exam's text: its places count once (at the real exam) but its paper counts.
  assert.equal(stats({ staff: true })['w:address'].mock, 3, 'mock copy of real-exam text not counted twice; short blocks (stems, transcript lines < 40 chars) count per paper')
  assert.equal(stats({ staff: true })['w:address'].gaokao, 5)
  assert.equal(stats({ staff: true })['w:address'].papers, 2)
  assert.equal(publicStats['w:address'].papers, 1)
  assert.deepEqual(publicStats['w:address'].senses, { 'w:address#s2': { gaokao: 1, mock: 0 } })
  assert.equal(publicStats['w:address'].unassigned.gaokao, 4)
  assert.equal(publicStats['w:address'].gaokaoRecent5, 5)
  assert.deepEqual(publicStats['w:address'].byYear, { 2025: 5 })
  assert.equal(publicStats['w:address'].byGroupType.listening, 2)
  assert.equal(publicStats['w:leave'], undefined, 'ambiguous "leaves" and shared "left" wait for a sense before counting')
  assert.equal(publicStats['w:observation'], undefined, 'answer rows are not counted')

  // Settling an ambiguous candidate removes its rivals and counts it.
  const pending = publicView.rows.find(row => row.surface === 'leaves' && row.blockKind === 'paragraph' && row.entryId === 'w:leaf')
  const write = index.writeSenseAnnotations([{ paperId: 'paper-gaokao-2025-otter', blockKey: pending.blockKey, sentence: pending.sentence,
    start: pending.start, end: pending.end, entryId: 'w:leaf', senseId: 'w:leaf#s1', blockHash: pending.blockHash }], { source: 'agent' })
  assert.equal(write.accepted, 1)
  const staffPending = index.listPaperOccurrences('paper-mock-otter-staff', { viewer: { staff: true } }).rows
    .find(row => row.surface === 'leaves' && row.blockKind === 'paragraph' && row.entryId === 'w:leave')
  const deferred = index.writeSenseAnnotations([{ paperId: 'paper-mock-otter-staff', blockKey: staffPending.blockKey,
    sentence: staffPending.sentence, start: staffPending.start, end: staffPending.end, entryId: 'w:leave', senseId: 'w:leave#s1',
    blockHash: staffPending.blockHash }],
  { source: 'agent', recompute: false })
  assert.equal(deferred.accepted, 1)
  assert(index.dirtyEntryIds().includes('w:leave'), 'a deferred annotation recompute is recorded')
  index.recomputeStats(index.dirtyEntryIds())
  const refused = index.writeSenseAnnotations([{ paperId: 'paper-gaokao-2025-otter', blockKey: pending.blockKey, sentence: 1,
    start: 0, end: 2, entryId: 'w:leaf', senseId: 'w:leaf#s1', blockHash: 'sha256:stale' }], { source: 'agent' })
  assert.deepEqual(refused.rejected.map(item => item.reason), ['blockHashMismatch'])
  const after = index.listPaperOccurrences('paper-gaokao-2025-otter', {}).rows.filter(row => row.surface === 'leaves' && row.blockKind === 'paragraph')
  assert.deepEqual(after.map(row => [row.entryId, row.ambiguous, row.senseId]), [['w:leaf', false, 'w:leaf#s1']])
  assert.equal(index.entryStats(['w:leaf'])['w:leaf'].gaokao, 1)

  // Reindexing the same text keeps both annotations; a changed sentence does not inherit them.
  indexPaper(index, paperFor('paper-gaokao-2025-otter', { version: 'v2' }), options)
  const kept = index.listPaperOccurrences('paper-gaokao-2025-otter', {}).rows
  assert.equal(kept.find(row => row.surface === 'addressed').senseId, 'w:address#s2')
  assert.equal(kept.find(row => row.surface === 'leaves' && row.blockKind === 'paragraph').senseId, 'w:leaf#s1')
  indexPaper(index, paperFor('paper-gaokao-2025-otter', { version: 'v3', text: 'We must address the leaves today. Fine.' }), options)
  const changed = index.listPaperOccurrences('paper-gaokao-2025-otter', {}).rows
  assert.equal(changed.filter(row => row.surface === 'leaves' && row.blockKind === 'paragraph').length, 2,
    'an annotation bound to an old block hash does not settle the changed sentence')

  // Entry occurrences: filters, facets, cursor, sentence text; passages grouped by question group.
  const page = index.reference.listEntryOccurrences('w:address', { limit: 2 })
  assert.equal(page.total, 5)
  assert.equal(page.items.length, 2)
  assert(page.nextCursor)
  const rest = index.reference.listEntryOccurrences('w:address', { cursor: page.nextCursor, limit: 10 })
  assert.equal(rest.items.length, 3)
  assert.equal(rest.nextCursor, null)
  assert.deepEqual(page.facets.groupTypes, { reading: 3, listening: 2 })
  assert.equal(index.reference.listEntryOccurrences('w:address', { groupType: 'listening' }).total, 2)
  // Long blocks the real exam shares (paragraph 2) are listed once, at the real exam, with the mock paper in alsoIn
  // for staff; the mock's own paragraph 1 (v3 changed the real one) and its short blocks (< 40 chars) are its own.
  assert.equal(index.reference.listEntryOccurrences('w:address', { viewer: { staff: true }, tier: 'mock' }).total, 4)
  const staffPage = index.reference.listEntryOccurrences('w:address', { viewer: { staff: true }, limit: 20 })
  assert.equal(staffPage.total, 9)
  assert.deepEqual(staffPage.items.filter(item => item.alsoIn.length).map(item => [item.tier, item.blockKind,
    item.alsoIn.map(other => other.paperId).join()]), [['gaokao', 'paragraph', 'paper-mock-otter-staff']])
  assert(index.reference.listEntryOccurrences('w:address', { limit: 20 }).items.every(item => item.alsoIn.length === 0), 'staff copies never named to the public')
  assert.deepEqual(index.reference.listEntryPassages('w:address', { viewer: { staff: true } }).items[0].alsoIn.map(item => item.paperId), ['paper-mock-otter-staff'])
  assert.equal(index.reference.listEntryOccurrences('w:address', { tier: 'mock' }).total, 0)
  assert(page.items.every(item => item.sentenceText.includes(item.surface)))
  assert.equal(index.reference.listEntryOccurrences('w:observation').total, 0, 'answer rows hidden from entry occurrences')
  assert.equal(index.reference.listEntryOccurrences('w:observation', { role: 'answer' }).total, 0)
  assert.equal(index.reference.listEntryOccurrences('w:observation', { viewer: { answers: true } }).total, 1)
  assert.equal(index.reference.listEntryPassages('w:observation').items.length, 0, 'answer rows hidden from passages')
  assert(index.reference.listEntryOccurrences('w:address').items.every(item => item.isCorrect === null))
  const passages = index.reference.listEntryPassages('w:address', {})
  assert.deepEqual(passages.items.map(item => [item.groupId.split(':').at(-1), item.hits]), [['reading-a', 3], ['listening.long-form', 2]])
  const board = index.frequencyBoard({ sort: 'recent5', kind: 'word', limit: 3 })
  assert.deepEqual(board.items.slice(0, 2).map(item => item.entryId), ['w:the', 'w:address'])
  assert.equal(index.frequencyBoard({ entryIds: ['w:address'] }).items.length, 1)

  // An entry that loses every row (deleted entry, full rebuild) is cleared by the full recompute.
  index.db.prepare("DELETE FROM occurrence WHERE entry_id = 'w:look-forward-to'").run()
  index.recomputeAllStats()
  assert.equal(index.entryStats(['w:look-forward-to'])['w:look-forward-to'], undefined)
  // Deferred recompute is recorded with the row change, so a restart can catch up.
  index.removePaper('paper-mock-otter-staff', { recompute: false })
  assert(index.dirtyEntryIds().includes('w:address'))
  assert.equal(index.entryStats(['w:address'], { viewer: { staff: true } })['w:address'].mock, 4, 'stale until recomputed')
  index.recomputeStats(index.dirtyEntryIds())
  assert.deepEqual(index.dirtyEntryIds(), [])
  assert.equal(index.entryStats(['w:address'], { viewer: { staff: true } })['w:address'].mock, 0)
  indexPaper(index, paperFor('paper-mock-otter-staff', { visibility: 'staff', tier: 'mock' }), options)
  // A failed paper shows nothing and records the failed version.
  index.markPaperFailed({ paperId: 'paper-mock-otter-staff', versionName: 'v9', publicationDigest: 'x', visibility: 'staff' }, new Error('boom'))
  assert.equal(index.listPaperOccurrences('paper-mock-otter-staff', { viewer: { staff: true } }), null)
  assert.equal(index.indexedPapers().get('paper-mock-otter-staff').versionName, 'v9')
  index.recomputeStats(index.dirtyEntryIds())
  assert.equal(index.entryStats(['w:address'], { viewer: { staff: true } })['w:address'].mock, 0)
  indexPaper(index, paperFor('paper-mock-otter-staff', { visibility: 'staff', tier: 'mock' }), options)
  assert.deepEqual(index.writeSenseAnnotations([{ paperId: 'paper-mock-otter-staff', groupId: 'g', locator: 'l', sentence: 1, start: 0,
    end: 1, entryId: 'w:address', senseId: 'w:leaf#s1' }], { source: 'agent' }).rejected.map(item => item.reason), ['incomplete'],
  'a sense of another entry is refused')

  // Withdrawal: the paper's rows go and the counts follow.
  index.removePaper('paper-gaokao-2025-otter')
  assert.equal(index.entryStats(['w:address'])['w:address'], undefined)
  assert.equal(index.entryStats(['w:address'], { viewer: { staff: true } })['w:address'].mock, 5)
  index.close()
  // The old full-entry reads (no list index behind them) are a test oracle only: nothing under server/ calls them.
  {
    const { readdirSync, readFileSync, statSync } = await import('node:fs')
    const serverDir = new URL('../server/', import.meta.url)
    const callers = readdirSync(serverDir, { recursive: true }).filter(file => /\.m?js$/.test(file) && statSync(new URL(file.split(/[\\/]/).join('/'), serverDir)).isFile()
      && file.split(/[\\/]/).join('/') !== 'paper-dictionary/otterIndex.mjs'
      && /listEntry(Occurrences|Passages)\b/.test(readFileSync(new URL(file.split(/[\\/]/).join('/'), serverDir), 'utf8')))
    assert.deepEqual(callers, [], 'only the reference oracle reads an entry the old way')
  }
  assert.equal(emptyOtterIndex('missing').listEntryOccurrencesFast('w:x').total, 0)
  console.log('ok otter index store: viewer and answer filters, annotations by anchor, ambiguity, incremental counts, withdrawal')

  // ---- 完形的选项带上空所在的一句（BUB-786），正文里的词照旧 ----
  {
    const cloze = openOtterIndex({ filePath: path.join(directory, 'cloze.sqlite'), now: () => Date.UTC(2026, 11, 10) })
    const id = 'paper-gaokao-2025-cloze'
    const group = (name, sentence) => ({ groupId: `group:${id}:${name}`, groupType: name,
      passage: { paragraphs: [{ paragraphId: `block:${id}:${name}:1`, text: 'Snow fell.' }, { paragraphId: `block:${id}:${name}:2`, text: sentence }] },
      questions: [41, 42].map(number => ({ questionId: `question:${id}:${name}:${number}`, number, stem: '', answer: 'A',
        options: [{ label: 'A', text: number === 41 ? 'address' : 'the' }, { label: 'B', text: 'observation' }] })) })
    indexPaper(cloze, { ...paperFor(id), listeningAnalysis: undefined,
      groups: [group('cloze', 'It was cold. They had to __41__ the problem and __42__ rest. We left.'), group('reading', 'A __41__ here.')] }, options)
    const placesOf = (entryId, type) => cloze.entryPassageGroups(entryId, { viewer: {} }).groups.find(item => item.groupType === type).places
    assert.deepEqual(placesOf('w:address', 'cloze').map(place => [place.sentenceText, place.blank]),
      [['address', { text: 'They had to ____ the problem and ____ rest.', ranges: [[12, 16]] }]])
    assert.deepEqual(placesOf('w:the', 'cloze').map(place => [place.role, place.blank?.ranges]), [['passage', undefined], ['option', [[33, 37]]]])
    assert.equal(placesOf('w:address', 'reading')[0].blank, undefined, 'other options are read as they are')
    assert.deepEqual(cloze.entryPassageGroups('w:address', { viewer: {}, groupType: 'cloze' }).bySource, { real: 1, mock: 0 }, 'the group counts follow the filters')
    // 只读这一组的段落（BUB-653）：看真正跑的那条语句，不另抄一份。
    const prepare = DatabaseSync.prototype.prepare
    const reads = new Set()
    const reopened = openOtterIndex({ filePath: path.join(directory, 'cloze.sqlite'), readOnly: true })
    try {
      DatabaseSync.prototype.prepare = function (sql) { reads.add(sql); return prepare.call(this, sql) }
      reopened.entryPassageGroups('w:address', { viewer: {} })
    } finally { DatabaseSync.prototype.prepare = prepare }
    const blockReads = [...reads].filter(sql => /FROM block\b/.test(sql))
    assert.equal(blockReads.length, 1, blockReads.join('\n'))
    const plan = reopened.db.prepare(`EXPLAIN QUERY PLAN ${blockReads[0]}`).all('', '', '').map(row => row.detail).join()
    assert.match(plan, /SEARCH block USING .*\(paper_id=\? AND block_key>\? AND block_key<\?\)/, 'only the paragraphs of the group are read')
    reopened.close()
    cloze.close()
  }

  // ---- the same text in several papers counts once; papers still count each ----
  const dedupe = openOtterIndex({ filePath: path.join(directory, 'dedupe.sqlite'), now: () => Date.UTC(2026, 11, 10) })
  const statOf = (viewer) => dedupe.entryStats(['w:address'], { viewer })['w:address']
  indexPaper(dedupe, paperFor('paper-gaokao-2025-a'), options)
  const single = statOf(undefined)
  indexPaper(dedupe, paperFor('paper-gaokao-2025-b'), options)
  const twice = statOf(undefined)
  // address sits in two long paragraphs (counted once) and three short blocks under 40 chars (stem, listening
  // stem, transcript line), which still count per paper.
  const short = 3
  assert.deepEqual([twice.gaokao, twice.gaokaoRecent5, twice.unassigned.gaokao], [single.gaokao + short,
    single.gaokaoRecent5 + short, single.unassigned.gaokao + short], 'two identical papers: long text once, short blocks each')
  assert.deepEqual(twice.senses, single.senses)
  assert.equal(twice.papers, 2, 'papers are counted as they are')
  const listed = dedupe.reference.listEntryOccurrences('w:address', { limit: 50 })
  assert.equal(listed.total, twice.gaokao)
  assert.deepEqual(listed.items.filter(item => item.alsoIn.length).map(item => [item.paperId, item.blockKind,
    item.alsoIn.map(o => o.paperId).join()]), [['paper-gaokao-2025-a', 'paragraph', 'paper-gaokao-2025-b'],
    ['paper-gaokao-2025-a', 'paragraph', 'paper-gaokao-2025-b']], 'long text listed at the representative, the copy in alsoIn')
  // Identical one-word options in two papers each count: how often a word was a cloze option must stay right.
  const optionRows = dedupe.reference.listEntryOccurrences('w:leaf', { role: 'option', limit: 50 })
  assert.equal(optionRows.total, 2, 'short identical options count per paper')
  assert(optionRows.items.every(item => item.alsoIn.length === 0))
  // Representatives: real exam before mock, public before staff; each audience picks among what it can see.
  dedupe.removePaper('paper-gaokao-2025-a')
  dedupe.removePaper('paper-gaokao-2025-b')
  indexPaper(dedupe, paperFor('paper-gaokao-2025-s', { visibility: 'staff' }), options)
  indexPaper(dedupe, paperFor('paper-mock-2026-p', { tier: 'mock' }), options)
  const publicCounts = statOf(undefined)
  assert.deepEqual([publicCounts.gaokao, publicCounts.mock, publicCounts.papers], [0, single.gaokao, 1],
    'the public counts the public mock copy: a staff real exam neither hides it nor leaks')
  const staffView = statOf({ staff: true })
  assert.deepEqual([staffView.gaokao, staffView.mock, staffView.papers], [single.gaokao, short, 2],
    'staff count the long text once, at the real exam')
  const publicList = dedupe.reference.listEntryOccurrences('w:address', { limit: 50 })
  assert(publicList.items.every(item => item.paperId === 'paper-mock-2026-p' && item.alsoIn.length === 0), 'no staff paper named to the public')
  assert.equal(dedupe.reference.listEntryOccurrences('w:address', { viewer: { staff: true }, tier: 'mock' }).total, short,
    'a mock copy of real-exam text is not a mock occurrence')
  indexPaper(dedupe, paperFor('paper-gaokao-2025-p'), options)
  assert(dedupe.reference.listEntryOccurrences('w:address', { viewer: { staff: true }, limit: 50 }).items
    .filter(item => item.alsoIn.length).every(item => item.paperId === 'paper-gaokao-2025-p'), 'a public real exam is preferred over a staff one')
  // A place still ambiguous in one paper and settled in its copy: counted and listed at the settled copy.
  const raw = (paperId, tier) => ({ paperId, versionName: 'v1', publicationDigest: 'd', visibility: 'public', tier, year: 2024,
    title: paperId, shortTitle: paperId, matcherVersion: 'm' })
  const ambBlock = [{ blockKey: 'k1', ordinal: 0, groupId: 'g1', groupType: 'reading', blockKind: 'paragraph', locator: 'p1',
    text: 'He left the bank.', blockHash: 'H-bank' }]
  const ambRow = { blockKey: 'k1', sentence: 1, sentenceStart: 0, start: 12, end: 16, surface: 'bank', entryId: 'w:bank' }
  dedupe.replacePaper(raw('paper-gaokao-amb', 'gaokao'), ambBlock, [{ ...ambRow, ambiguous: true }, { ...ambRow, entryId: 'w:bank2', ambiguous: true }])
  dedupe.replacePaper(raw('paper-mock-amb', 'mock'), ambBlock, [{ ...ambRow, ambiguous: false }])
  assert.equal(dedupe.entryStats(['w:bank'])['w:bank'].mock, 1)
  const settledList = dedupe.reference.listEntryOccurrences('w:bank', { tier: 'mock' })
  assert.deepEqual([settledList.total, settledList.facets.tier], [1, { mock: 1 }], 'list and counts pick the same representative')
  assert.equal(dedupe.reference.listEntryPassages('w:bank').total, 1)
  dedupe.close()
  // Long answer text dedupes among answers only: answer viewers see one answer row (copy in alsoIn) plus the
  // passage holding the same words; viewers without answers never see answer-only papers in alsoIn.
  const answers = openOtterIndex({ filePath: path.join(directory, 'dedupe-answers.sqlite'), now: () => Date.UTC(2026, 11, 10) })
  const longAnswer = 'Careful observation revealed extraordinary astronomical phenomena.' // ≤8 words: answers longer are not indexed
  indexPaper(answers, paperFor('paper-gaokao-2025-x', { answer: longAnswer }), options)
  indexPaper(answers, paperFor('paper-gaokao-2025-y', { answer: longAnswer }), options)
  indexPaper(answers, paperFor('paper-gaokao-2025-z', { text: longAnswer, answer: 'zorbling' }), options)
  const withAnswerRows = answers.reference.listEntryOccurrences('w:observation', { viewer: { answers: true }, limit: 50 })
  assert.deepEqual(withAnswerRows.items.map(item => [item.paperId, item.role, item.alsoIn.map(o => o.paperId).join()]),
    [['paper-gaokao-2025-x', 'answer', 'paper-gaokao-2025-y'], ['paper-gaokao-2025-z', 'passage', '']],
    'answer text dedupes against answer text only')
  assert.equal(withAnswerRows.total, 2)
  const noAnswerRows = answers.reference.listEntryOccurrences('w:observation', { limit: 50 })
  assert.deepEqual(noAnswerRows.items.map(item => [item.paperId, item.role, item.alsoIn.length]), [['paper-gaokao-2025-z', 'passage', 0]],
    'answer-only copies stay out of alsoIn without answer access')
  assert.deepEqual(answers.reference.listEntryPassages('w:observation').items.map(item => [item.paperId, item.alsoIn.length]),
    [['paper-gaokao-2025-z', 0]])
  answers.close()
  // A file from before the stored flags: lists answer `pending` until the list indexes (built on another
  // connection) and a full recompute under the current rules exist, then match a fresh build exactly.
  const migrateFile = path.join(directory, 'dedupe-migrate.sqlite')
  const fresh = openOtterIndex({ filePath: migrateFile, now: () => Date.UTC(2026, 11, 10) })
  for (const id of ['paper-gaokao-2025-m1', 'paper-gaokao-2025-m2']) indexPaper(fresh, paperFor(id), options)
  indexPaper(fresh, paperFor('paper-mock-2026-m3', { tier: 'mock', visibility: 'staff' }), options)
  const expected = JSON.stringify([fresh.reference.listEntryOccurrences('w:address', { limit: 50 }),
    fresh.reference.listEntryPassages('w:address', { viewer: { staff: true } }), fresh.entryStats(['w:address'])])
  fresh.close()
  const old = new DatabaseSync(migrateFile)
  old.exec(`DROP INDEX occurrence_list_public; DROP INDEX occurrence_list_all; DROP TABLE entry_facet; DROP TABLE entry_group;
    ALTER TABLE occurrence DROP COLUMN tier_rank; ALTER TABLE occurrence DROP COLUMN year_key;
    DELETE FROM meta WHERE key LIKE 'list_%';
    DROP INDEX IF EXISTS occurrence_rep_public; DROP INDEX IF EXISTS occurrence_rep_all; DROP INDEX block_hash; DROP INDEX occurrence_block;
    ALTER TABLE occurrence DROP COLUMN rep_public; ALTER TABLE occurrence DROP COLUMN rep_all;
    UPDATE meta SET value = 'stats-3-block-dedupe-40' WHERE key = 'stats_version'`)
  old.close()
  // The service probes the file read-only before opening it for writing: that must work before the columns exist.
  const probe = openOtterIndex({ filePath: migrateFile, readOnly: true })
  assert.equal(probe.available === false, false, 'a read-only open of a file without the flag columns succeeds')
  assert.equal(probe.status().listsReady, false)
  probe.close()
  const migrated = openOtterIndex({ filePath: migrateFile, now: () => Date.UTC(2026, 11, 10) })
  assert.equal(migrated.pendingIndexes().length, 2, 'opening an existing file builds no index on the main thread')
  assert.equal(migrated.reference.listEntryOccurrences('w:address').pending, true, 'lists wait for the flags')
  assert.equal(migrated.reference.listEntryPassages('w:address').pending, true)
  for (const sql of migrated.pendingIndexes()) migrated.db.exec(sql)
  migrated.indexesBuilt()
  assert.equal(migrated.pendingIndexes().length, 0)
  assert.equal(migrated.listsReady(), false, 'still waiting for the recompute under the current rules')
  let steps = 0
  for (const _ of migrated.recomputeStatsSteps(migrated.statEntryIds())) steps++
  assert(steps >= migrated.statEntryIds().length, 'the recompute yields at least once per entry')
  migrated.setMeta('stats_version', OTTER_STATS_VERSION)
  assert.equal(JSON.stringify([migrated.reference.listEntryOccurrences('w:address', { limit: 50 }),
    migrated.reference.listEntryPassages('w:address', { viewer: { staff: true } }), migrated.entryStats(['w:address'])]), expected,
  'after the migration lists and counts match a fresh build')
  // A write between two steps of an entry leaves that entry dirty instead of writing stale flags.
  const interrupted = migrated.recomputeStatsSteps(['w:address'])
  interrupted.next()
  assert(!migrated.dirtyEntryIds().includes('w:address'))
  migrated.recomputeStats(['w:leaf'])
  ;[...interrupted]
  assert(migrated.dirtyEntryIds().includes('w:address'), 'rows changed under the recompute: entry stays dirty')
  // Sliced indexing writes nothing for a paper whose publication changed while it was being matched.
  const sliced = await indexPaperSliced(migrated, paperFor('paper-gaokao-2025-moved'), { ...options, pause: () => Promise.resolve(),
    sliceMs: 0, stillCurrent: () => false })
  assert.equal(sliced, null)
  assert(!migrated.indexedPapers().has('paper-gaokao-2025-moved'), 'a paper that changed under the matcher is not written')
  const slicedOk = await indexPaperSliced(migrated, paperFor('paper-gaokao-2025-moved'), { ...options, pause: () => Promise.resolve(), sliceMs: 0 })
  assert.equal(slicedOk.paperId, 'paper-gaokao-2025-moved')
  assert(migrated.listPaperOccurrences('paper-gaokao-2025-moved').rows.length > 0)

  // The reads before a paper's transaction (BUB-591) leave a gap other writes can use. A write still open there is
  // waited for, the paper is not marked failed; a sense written there is in the new rows; a paper that changed there is
  // not written.
  const gapId = 'paper-gaokao-2025-gap'
  const gapPaper = paperFor(gapId)
  assert(await indexPaperSliced(migrated, gapPaper, { ...options, recompute: true, pause: () => Promise.resolve(), sliceMs: 0 }))
  const gapState = () => migrated.db.prepare('SELECT version_name, status FROM paper_index WHERE paper_id = ?').get(gapId)
  const revisedGap = { ...gapPaper, versionName: 'v-gap', publicationDigest: 'sha256:gap' }
  let asked = 0
  const late = await indexPaperSliced(migrated, revisedGap, { ...options, recompute: true, pause: () => Promise.resolve(), sliceMs: 0,
    stillCurrent: () => ++asked < 2 })
  assert.deepEqual([late, asked, migrated.writeOpen()], [null, 2, false], 'asked again right before the transaction')
  assert.equal(gapState().version_name, gapPaper.versionName, 'the old version stays')
  const open = migrated.removePaperSteps('paper-gaokao-2025-moved', { recompute: true })
  open.next()
  assert.equal(migrated.writeOpen(), true)
  assert.throws(() => migrated.replacePaper(paperIndexMeta(revisedGap, options.matcherVersion), [], []), error => error.code === 'OTTER_WRITE_OPEN')
  let waits = 0
  let pauses = 0
  const waited = await indexPaperSliced(migrated, revisedGap, { ...options, recompute: true, sliceMs: Infinity, pause: async () => {
    pauses++
    if (!migrated.writeOpen()) return
    if (++waits < 3) return
    while (!open.next().done);
    const row = migrated.db.prepare(`SELECT o.*, b.block_hash FROM occurrence o JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
      WHERE o.paper_id = ? AND o.sense_id IS NULL AND o.ambiguous = 0 LIMIT 1`).get(gapId)
    const result = migrated.writeSenseAnnotations([{ paperId: gapId, blockKey: row.block_key, sentence: row.sentence, start: row.start_cp,
      end: row.end_cp, entryId: row.entry_id, senseId: `${row.entry_id}#gap`, blockHash: row.block_hash }], { source: 'agent', ruleVersion: 'test' })
    assert.equal(result.accepted, 1)
  } })
  assert.deepEqual([waits, pauses, waited.paperId], [3, 3, gapId], 'waits for the open write, then goes on')
  assert.deepEqual({ ...gapState() }, { version_name: 'v-gap', status: 'indexed' })
  assert.equal(migrated.db.prepare("SELECT COUNT(*) AS n FROM occurrence WHERE paper_id = ? AND sense_id LIKE '%#gap'").get(gapId).n, 1)

  // A paper's write yields inside one transaction (replacePaperSteps): another connection sees none of it until the
  // last step, an abandoned write rolls back, and the connection refuses other writes while it is open.
  const stepPaper = paperFor('paper-gaokao-2025-steps')
  const stepRows = buildPaperIndex(stepPaper, options)
  const stepMeta = paperIndexMeta(stepPaper, options.matcherVersion)
  const reader = openOtterIndex({ filePath: migrateFile, readOnly: true })
  const others = () => reader.db.prepare("SELECT COUNT(*) AS n FROM occurrence WHERE paper_id = 'paper-gaokao-2025-steps'").get().n
  const abandoned = migrated.replacePaperSteps(stepMeta, stepRows.blocks, stepRows.rows, stepRows.strays, { recompute: false })
  abandoned.next()
  abandoned.next()
  assert.equal(migrated.writeOpen(), true)
  assert.throws(() => migrated.recomputeStats(['w:leaf']), error => error.code === 'OTTER_WRITE_OPEN')
  assert.equal(migrated.replacePaperSteps(stepMeta, [], [], [], { recompute: false }).next().value, 'write-open', 'a second paper waits')
  assert.throws(() => migrated.replacePaper(stepMeta, [], []), error => error.code === 'OTTER_WRITE_OPEN')
  assert.equal(reader.listPaperOccurrences('paper-gaokao-2025-steps'), null, 'a read-only connection sees no half-written paper')
  abandoned.return()
  assert.equal(migrated.writeOpen(), false)
  assert(!migrated.indexedPapers().has('paper-gaokao-2025-steps'), 'an abandoned write rolls back')
  const writing = migrated.replacePaperSteps(stepMeta, stepRows.blocks, stepRows.rows, stepRows.strays, { recompute: false })
  let writeSteps = 0
  let written = writing.next()
  for (; !written.done; written = writing.next()) {
    writeSteps++
    assert.equal(others(), 0, 'nothing is visible before the last step')
  }
  assert(writeSteps > 1)
  assert.equal(others(), written.value.occurrences, 'the whole paper appears at the commit')
  assert.equal(migrated.writeOpen(), false)
  // Rewriting a paper deletes its old rows in steps too and ends with the same rows.
  const again = migrated.replacePaper(stepMeta, stepRows.blocks, stepRows.rows, stepRows.strays, { recompute: false })
  assert.equal(again.occurrences, written.value.occurrences)
  // Withdrawing a paper deletes its rows in steps inside one transaction too; abandoning it rolls back.
  const removing = migrated.replacePaper(stepMeta, stepRows.blocks, stepRows.rows, stepRows.strays, { recompute: false })
  const abandonedRemoval = migrated.removePaperSteps('paper-gaokao-2025-steps', { recompute: false })
  abandonedRemoval.next()
  abandonedRemoval.next()
  assert.equal(migrated.writeOpen(), true)
  abandonedRemoval.return()
  assert.equal(others(), removing.occurrences, 'an abandoned withdrawal leaves the paper')
  let removalSteps = 0
  const removal = migrated.removePaperSteps('paper-gaokao-2025-steps', { recompute: false })
  for (let step = removal.next(); !step.done; step = removal.next()) removalSteps++
  assert(removalSteps > 1)
  assert.equal(others(), 0)
  assert(!migrated.indexedPapers().has('paper-gaokao-2025-steps'))
  // An error between steps rolls the write back before markPaperFailed records the failure.
  await assert.rejects(indexPaperSliced(migrated, paperFor('paper-gaokao-2025-fails'), { ...options, sliceMs: 0,
    pause: async () => { if (migrated.writeOpen()) throw new Error('pause failed') } }), /pause failed/)
  assert.equal(migrated.writeOpen(), false)
  assert.equal(migrated.indexedPapers().get('paper-gaokao-2025-fails')?.status, 'failed', 'the failure is recorded after the rollback')
  assert.equal(reader.db.prepare("SELECT COUNT(*) AS n FROM occurrence WHERE paper_id = 'paper-gaokao-2025-fails'").get().n, 0)
  reader.close()
  migrated.close()
  console.log('ok otter index dedupe: same text counts once, papers count each, representatives per audience')

  // The writer's connection never checkpoints on a commit; the writer runs PASSIVE checkpoints after a reconcile.
  const manual = openOtterIndex({ filePath: migrateFile, manualCheckpoint: true })
  assert.equal(manual.db.prepare('PRAGMA wal_autocheckpoint').get().wal_autocheckpoint, 0)
  assert.equal(manual.db.prepare('PRAGMA synchronous').get().synchronous, 2, 'synchronous stays FULL: sense annotations live only here')
  manual.setMeta('checkpoint_probe', '1')
  const checkpointed = manual.db.prepare('PRAGMA wal_checkpoint(PASSIVE)').get()
  assert.equal(checkpointed.busy, 0)
  assert.equal(checkpointed.log, checkpointed.checkpointed, 'the whole WAL is copied')
  manual.close()
  console.log('ok otter index writes: a paper is written in steps inside one transaction, commits never checkpoint')

  // ---- service: reconcile against canonical publications ----
  const bankPath = path.join(directory, 'bank.sqlite')
  const bank = new DatabaseSync(bankPath)
  bank.exec(`CREATE TABLE canonical_paper_publications (paper_id TEXT, version_name TEXT, publication_digest TEXT,
    visibility TEXT, is_current INTEGER)`)
  const publish = (paperId, version, visibility) => {
    bank.prepare('UPDATE canonical_paper_publications SET is_current = 0 WHERE paper_id = ?').run(paperId)
    bank.prepare('INSERT INTO canonical_paper_publications VALUES (?, ?, ?, ?, 1)').run(paperId, version, `sha256:${paperId}:${version}`, visibility)
  }
  publish('paper-gaokao-2025-otter', 'v1', 'staff')
  publish('paper-mock-otter-staff', 'v1', 'staff')
  bank.close()
  const serviceFile = path.join(directory, 'service.sqlite')
  const env = { QUESTION_BANK_OTTER_INDEX_PATH: serviceFile }
  const openDatabase = () => new DatabaseSync(bankPath, { readOnly: true })
  const loads = []
  const loadPaper = async (_context, ref) => {
    loads.push(`${ref.paper_id}@${ref.version_name}`)
    return paperFor(ref.paper_id, { version: ref.version_name, visibility: ref.visibility,
      tier: ref.paper_id.includes('mock') ? 'mock' : 'gaokao' })
  }
  // Any warning fails the test, except a slow step: that is timing, and a shared CI runner stretches it.
  const quiet = { info() {}, warn(message) { if (!/slow step|agent-skip-entries\.json missing/.test(message)) throw new Error(message) } }
  const service = createOtterIndexService({ rootDir: directory, openDatabase, paperAssetsDir: directory, env, logger: quiet,
    pauseMs: 0, loadPaper, inProcess: true })
  assert.deepEqual(await service.reconcile(), { skipped: 'not-ready' }, 'nothing happens before the backfill enables the file')
  // The service reads no full entry list (no route uses one): count through the test oracle on a read-only connection.
  const serviceListed = viewer => {
    const reader = openOtterIndex({ filePath: serviceFile, readOnly: true })
    try { return reader.reference?.listEntryOccurrences('w:address', { viewer }).total ?? 0 } finally { reader.close?.() }
  }
  assert.equal(serviceListed(), 0)
  const enabled = openOtterIndex({ filePath: serviceFile })
  enabled.setMeta('index_enabled', '1')
  enabled.close()
  // The test root has no entry files: hand the matcher's entries to the service through the same reader.
  const { readMatchEntries } = await import('../server/paper-dictionary/otterIndexer.mjs')
  assert.equal(readMatchEntries(directory).size, 0)
  const withEntries = createOtterIndexService({ rootDir: directory, openDatabase, paperAssetsDir: directory, env, logger: quiet,
    pauseMs: 0, loadPaper, entries, inProcess: true })
  const first = await withEntries.reconcile()
  assert.deepEqual(first, { indexed: 2, removed: 0, failed: 0, skipped: 0 })
  assert.equal(serviceListed(), 0, 'soft-published papers stay staff-only')
  // Two staff papers with the same text: long-text places listed once (second paper in alsoIn), short blocks each.
  assert.equal(serviceListed({ staff: true }), 8)
  assert.equal(withEntries.index.entryStats(['w:address'], { viewer: { staff: true } })['w:address'].papers, 2)
  assert.deepEqual(await withEntries.reconcile(), { indexed: 0, removed: 0, failed: 0, skipped: 0 }, 'an unchanged catalog does nothing')
  const live = new DatabaseSync(bankPath)
  live.prepare("UPDATE canonical_paper_publications SET is_current = 0 WHERE paper_id = 'paper-gaokao-2025-otter'").run()
  live.prepare("INSERT INTO canonical_paper_publications VALUES ('paper-gaokao-2025-otter', 'v2', 'sha256:paper-gaokao-2025-otter:v2', 'public', 1)").run()
  live.prepare("UPDATE canonical_paper_publications SET is_current = 0 WHERE paper_id = 'paper-mock-otter-staff'").run()
  live.close()
  assert.deepEqual(await withEntries.reconcile(), { indexed: 1, removed: 1, failed: 0, skipped: 0 })
  assert.equal(serviceListed(), 5, 'the Owner-published version is public')
  assert.equal(withEntries.index.entryStats(['w:address'], { viewer: { staff: true } })['w:address'].mock, 0, 'withdrawn paper removed')
  assert.deepEqual(loads, ['paper-gaokao-2025-otter@v1', 'paper-mock-otter-staff@v1', 'paper-gaokao-2025-otter@v2'])
  assert.throws(() => withEntries.index.db.prepare("DELETE FROM occurrence").run(), 'consumers get a read-only connection')
  // Reads use their own read-only connection (never half a paper); a sense write while a paper's write is open
  // between steps waits in the writer's queue and commits after it, it does not answer 503.
  const during = []
  const writes = []
  // Many paragraphs, so the write takes several slices.
  const slowLoad = async (context, ref) => {
    const paper = paperFor(ref.paper_id, { version: ref.version_name, visibility: ref.visibility })
    paper.groups[0].passage.paragraphs = Array.from({ length: 400 }, (_, i) => ({ paragraphId: `p${i}`,
      text: `The address ${i} left the leaves they observed. They addressed the leaf again.` }))
    return paper
  }
  const probing = createOtterIndexService({ rootDir: directory, openDatabase, paperAssetsDir: directory, env, logger: quiet,
    pauseMs: 0, loadPaper: slowLoad, entries, inProcess: true })
  const publishLive = new DatabaseSync(bankPath)
  publishLive.prepare("INSERT INTO canonical_paper_publications VALUES ('paper-gaokao-2024-probe', 'v1', 'sha256:probe', 'staff', 1)").run()
  publishLive.close()
  let reconciling = true
  const prober = (async () => {
    while (reconciling) {
      const rows = probing.index.listPaperOccurrences('paper-gaokao-2024-probe', { viewer: { staff: true } })?.rows.length ?? 0
      if (probing.index.ready && writes.length < 20) writes.push(probing.index.writeSenseAnnotations([], { source: 'agent' }))
      during.push(rows)
      await new Promise(resolve => setImmediate(resolve))
    }
  })()
  await probing.reconcile()
  reconciling = false
  await prober
  const full = probing.index.listPaperOccurrences('paper-gaokao-2024-probe', { viewer: { staff: true } }).rows.length
  // 网站主线程拿到的是这层转发：没转发的话，本卷词汇会悄悄退回一口气读。
  const probeSteps = probing.index.listPaperOccurrencesSteps('paper-gaokao-2024-probe', { viewer: { staff: true } })
  let probeStep = probeSteps.next()
  while (!probeStep.done) probeStep = probeSteps.next()
  assert.deepEqual(probeStep.value, probing.index.listPaperOccurrences('paper-gaokao-2024-probe', { viewer: { staff: true } }), 'the service forwards the read in steps')
  assert(full > 0)
  assert(during.every(rows => rows === 0 || rows === full), `reads never see half a paper: ${JSON.stringify(during)}`)
  const queuedWrites = await Promise.all(writes)
  assert(queuedWrites.length > 1 && queuedWrites.every(result => Number.isInteger(result.generation)), 'queued sense writes commit and return their generation')
  await probing.stop()
  // Every reconcile logs the WAL size after its worker checkpoint; past the limit it alerts and truncates the WAL.
  const walLines = []
  const walWatch = createOtterIndexService({ rootDir: directory, openDatabase, paperAssetsDir: directory, env, pauseMs: 0, loadPaper, entries,
    walAlertBytes: 1, inProcess: true, logger: { info: line => walLines.push(line), warn: line => walLines.push(`WARN ${line}`) } })
  await walWatch.reconcile()
  assert(walLines.some(line => /^\[otter-index\] wal [\d.]+ MB, checkpoint \d+\/\d+ frames/u.test(line)), walLines.join('\n'))
  assert(walLines.some(line => line.startsWith('WARN [otter-index] ALERT otter WAL: WAL')), 'a WAL past the limit gets an alert line')
  assert(walLines.some(line => /TRUNCATE checkpoint .* busy 0/u.test(line)), walLines.join('\n'))
  assert.match(healthConditions().find(item => item.key === 'otter-wal')?.text ?? '', /词典库 WAL/u, 'the alert watcher gets the WAL condition')
  assert.equal(statSync(`${serviceFile}-wal`, { throwIfNoEntry: false })?.size ?? 0, 0, 'the TRUNCATE checkpoint empties the WAL')
  await walWatch.stop()
  assert(!healthConditions().some(item => item.key === 'otter-wal'), 'stopping the service clears its condition')
  await withEntries.stop()
  await service.stop()
  assert.throws(() => createOtterIndexService({ rootDir: directory, openDatabase, paperAssetsDir: directory, env, loadPaper }),
    /loadPaperModule/, 'a function cannot cross into the worker')
  console.log('ok otter index service: waits for backfill, follows soft publish, Owner publish and withdrawal')

  await verifyWriterWorker()
} finally {
  rmSync(directory, { recursive: true, force: true })
}

// ---- the writer worker: the server's only writer of otter.sqlite ----
async function verifyWriterWorker() {
  // Any warning fails the test, except a slow step: that is timing, and a shared CI runner stretches it.
  const quiet = { info() {}, warn(message) { if (!/slow step|agent-skip-entries\.json missing/.test(message)) throw new Error(message) } }
  const quietWarn = { info() {}, warn() {} }
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  async function until(check, what, timeoutMs = 20_000) {
    const deadline = Date.now() + timeoutMs
    while (!check()) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
      await wait(2)
    }
  }
  const root = path.join(directory, 'worker')
  mkdirSync(path.join(root, 'otter-test-papers'), { recursive: true })
  const bankFile = path.join(root, 'bank.sqlite')
  const bankDb = new DatabaseSync(bankFile)
  bankDb.exec(`CREATE TABLE canonical_paper_publications (paper_id TEXT, version_name TEXT, publication_digest TEXT,
    visibility TEXT, is_current INTEGER)`)
  bankDb.close()
  const openBank = () => new DatabaseSync(bankFile, { readOnly: true })
  // Big papers, so a reconcile takes long enough to be cut in the middle.
  const writePaper = (paperId, version = 'v1') => {
    const paper = paperFor(paperId, { version, visibility: 'staff', tier: paperId.includes('mock') ? 'mock' : 'gaokao' })
    paper.groups[0].passage.paragraphs = Array.from({ length: 600 }, (_, i) => ({ paragraphId: `block:${paperId}:reading-a:${i}`,
      text: `The address ${i} left the leaves they observed. They addressed the leaf again, ${paperId}.` }))
    writeFileSync(path.join(root, 'otter-test-papers', `${paperId}@${version}.json`), JSON.stringify(paper))
  }
  const publishTo = (paperId, version, visibility = 'staff') => {
    const db = new DatabaseSync(bankFile)
    db.prepare('UPDATE canonical_paper_publications SET is_current = 0 WHERE paper_id = ?').run(paperId)
    if (version) db.prepare('INSERT INTO canonical_paper_publications VALUES (?, ?, ?, ?, 1)').run(paperId, version, `sha256:${paperId}:${version}`, visibility)
    db.close()
  }
  const enable = file => {
    const made = openOtterIndex({ filePath: file })
    made.setMeta('index_enabled', '1')
    made.close()
  }
  const snapshot = file => {
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      return JSON.parse(JSON.stringify({
        papers: db.prepare('SELECT paper_id, version_name, visibility, status FROM paper_index ORDER BY paper_id').all(),
        occurrences: db.prepare(`SELECT paper_id, block_key, sentence, start_cp, end_cp, entry_id, sense_id, ambiguous, rep_public, rep_all
          FROM occurrence ORDER BY paper_id, block_key, sentence, start_cp, entry_id`).all(),
        blocks: db.prepare('SELECT paper_id, block_key, block_hash FROM block ORDER BY paper_id, block_key').all(),
        stats: db.prepare('SELECT * FROM entry_stat ORDER BY entry_id, audience').all(),
        strays: db.prepare('SELECT paper_id, block_key, sentence, start_cp, fold, lemma FROM stray_word ORDER BY 1, 2, 3, 4, 5').all(),
        dirty: db.prepare('SELECT COUNT(*) AS n FROM stat_dirty').get().n,
      }))
    } finally { db.close() }
  }
  // Gaokao ids come both ways (paper-gaokao-2023-… and paper-2023-…): counts must not pick them by id.
  const papers = ['paper-gaokao-2021-w1', 'paper-gaokao-2022-w2', 'paper-2023-w3', 'paper-mock-w4']
  for (const paperId of papers) {
    writePaper(paperId)
    publishTo(paperId, 'v1')
  }
  const loadPaperModule = new URL('./lib/otterWriterTestPapers.mjs', import.meta.url).href
  // A clean build in-process (same writer code) is the reference a crashed and restarted worker must reach.
  const referenceFile = path.join(root, 'reference.sqlite')
  enable(referenceFile)
  const reference = createOtterWriter({ rootDir: root, openDatabase: openBank, paperAssetsDir: root, logger: quiet, pauseMs: 0, entries,
    env: { QUESTION_BANK_OTTER_INDEX_PATH: referenceFile }, loadPaper: (await import(loadPaperModule)).loadPaper })
  assert.equal((await reference.reconcile()).indexed, papers.length)
  await reference.stop()
  const readsChecked = await verifyReads(referenceFile, root)
  // A long reconcile copies the WAL back between steps; a stop copies what a cut-short reconcile committed.
  {
    const lines = []
    const capture = { info: line => lines.push(line), warn: line => lines.push(line) }
    const walFile = path.join(root, 'mid-checkpoint.sqlite')
    enable(walFile)
    const writer = createOtterWriter({ rootDir: root, openDatabase: openBank, paperAssetsDir: root, logger: capture, pauseMs: 0, entries,
      env: { QUESTION_BANK_OTTER_INDEX_PATH: walFile }, loadPaper: (await import(loadPaperModule)).loadPaper, midCheckpointIntervalMs: 0 })
    const cut = writer.reconcile()
    const probe = openOtterIndex({ filePath: walFile, readOnly: true })
    while (probe.status().papers < 2) await new Promise(resolve => setTimeout(resolve, 2))
    probe.close()
    await writer.stop()
    await cut.catch(() => null)
    assert(lines.some(line => /mid-reconcile checkpoint \d+\/\d+ frames/.test(line)), `mid-reconcile checkpoints: ${lines.join(' | ')}`)
    assert(lines.some(line => /checkpoint on stop \d+\/\d+ frames/.test(line)), `checkpoint on stop: ${lines.join(' | ')}`)
    assert(!lines.some(line => /checkpoint failed|mid-reconcile checkpoint failed/.test(line)), lines.join(' | '))
    assert.equal(statSync(`${walFile}-wal`, { throwIfNoEntry: false })?.size ?? 0, 0, 'closing after the stop checkpoint leaves no WAL behind')
  }
  // By WAL size too (the interval alone let a 12-15 prod full rebuild reach about 774 MiB): with no interval due, a
  // WAL file past midCheckpointWalBytes is copied back mid-reconcile; each checkpoint logs its size from the frame
  // count, and past the stop line raises the louder alert and the otter-wal-stop condition.
  {
    const lines = []
    const conditions = []
    const capture = { info: line => lines.push(line), warn: line => lines.push(line) }
    const walFile = path.join(root, 'wal-volume.sqlite')
    enable(walFile)
    const writer = createOtterWriter({ rootDir: root, openDatabase: openBank, paperAssetsDir: root, logger: capture, pauseMs: 0, entries,
      env: { QUESTION_BANK_OTTER_INDEX_PATH: walFile }, loadPaper: (await import(loadPaperModule)).loadPaper,
      midCheckpointIntervalMs: 1e9, midCheckpointWalBytes: 0, walAlertBytes: 1, walStopBytes: 2,
      onCondition: (key, value) => conditions.push([key, value]) })
    assert.equal((await writer.reconcile()).indexed, papers.length)
    await writer.stop()
    assert(lines.some(line => /mid-reconcile checkpoint \d+\/\d+ frames \([\d.]+ MB\)/.test(line)), `volume checkpoints: ${lines.join(' | ')}`)
    assert(lines.some(line => /ALERT otter WAL stop line: [\d.]+ MB > /.test(line)), `stop line: ${lines.join(' | ')}`)
    assert(conditions.some(([key, value]) => key === 'otter-wal-stop' && /越过停止线/.test(value?.text)), JSON.stringify(conditions))
    assert(lines.some(line => /wal peak this reconcile [\d.]+ MB/.test(line)), lines.join(' | '))
    assert(!lines.some(line => /checkpoint failed/.test(line)), lines.join(' | '))
  }
  // The sense queue's index is optional: failing to build it (here its name is taken) must not stop the reconcile,
  // and it is not tried again in the same run.
  {
    const lines = []
    const capture = { info: line => lines.push(line), warn: line => lines.push(line) }
    const file = path.join(root, 'no-queue-index.sqlite')
    copyFileSync(referenceFile, file) // rows in it: on an empty file the index comes with the schema
    const taken = openOtterIndex({ filePath: file })
    taken.db.exec('DROP INDEX IF EXISTS occurrence_single_sense; CREATE TABLE occurrence_single_sense (x)')
    taken.close()
    const writer = createOtterWriter({ rootDir: root, openDatabase: openBank, paperAssetsDir: root, logger: capture, pauseMs: 0, entries,
      env: { QUESTION_BANK_OTTER_INDEX_PATH: file }, loadPaper: (await import(loadPaperModule)).loadPaper })
    assert(await writer.reconcile(), 'the reconcile finishes')
    await writer.reconcile()
    await writer.stop()
    assert.equal(lines.filter(line => /single-sense index not built/.test(line)).length, 1, lines.join(' | '))
  }
  verifyEntryPaperPlans(referenceFile)
  const liveFile = path.join(root, 'live.sqlite')
  enable(liveFile)
  const lifetimeFile = path.join(root, 'lifetime.sqlite')
  enable(lifetimeFile)

  // From here on this thread only reads, as in the server.
  forbidMainThreadOtterWrites()
  assert.throws(() => openOtterIndex({ filePath: liveFile }), /writer worker/, 'the main thread cannot open the file for writing')
  const readOnlyView = openOtterIndex({ filePath: liveFile, readOnly: true })
  assert.equal(readOnlyView.available, true, 'reads still open')
  // The same call forbids the list reads on this thread (read switch, contract §8.3): they run in the insights worker.
  for (const read of [() => readOnlyView.listEntryPassagesFast('w:address'), () => readOnlyView.listEntryOccurrencesFast('w:address'),
    () => readOnlyView.entrySummaries(['w:address']), () => readOnlyView.entryPassageGroups('w:address'),
    () => readOnlyView.frequencyBoard({}), () => readOnlyView.boardRowsSteps({}).next(), () => readOnlyView.realPapers({})]) {
    assert.throws(read, error => error.code === 'OTTER_MAIN_THREAD_LIST_READ', 'list reads throw on the main thread')
  }
  readOnlyView.close()
  // In the insights worker the same reads answer, the same as on this thread before the call.
  {
    const view = openOtterIndex({ filePath: referenceFile, readOnly: true })
    const client = createInsightsWorkerClient({ rootDir: root, logger: quietWarn })
    try {
      for (const [op, args, expected] of readsChecked) {
        assert.deepEqual(await client.call(view, op, args), expected, `${op} in the worker equals the in-process read`)
      }
    } finally {
      await client.stop()
      view.close()
    }
    console.log('ok otter reads in the insights worker: summary, board and passages answer there, the main thread throws')
  }
  const env = { QUESTION_BANK_OTTER_INDEX_PATH: liveFile }
  const base = { rootDir: root, openDatabase: openBank, paperAssetsDir: root, bankDbPath: bankFile, env, pauseMs: 0, entries,
    loadPaperModule, quietWorker: true, logger: quietWarn }

  // A worker killed in the middle of a reconcile: in-flight requests fail with 503, the worker restarts, and the
  // next reconcile ends exactly where a clean build does.
  const service = createOtterIndexService({ ...base, restartDelaysMs: [20, 20, 20, 20, 20] })
  const cut = service.reconcile()
  await until(() => service.index.status().papers >= 1, 'the first paper')
  await service.terminateWorkerForTest()
  const cutResult = await cut.then(value => value, error => error)
  assert.equal(cutResult.code, 'OTTER_WRITER_DOWN', `the reconcile in flight fails: ${JSON.stringify(cutResult)}`)
  assert.equal(cutResult.status, 503)
  assert(service.index.status().papers < papers.length, 'it was cut before the last paper')
  await until(() => service.writerState().running, 'the restart')
  assert.deepEqual(service.index.writerState(), service.writerState(), 'route consumers read the writer state off the index facade')
  const redone = await service.reconcile()
  assert.equal(redone.failed, 0)
  assert.equal(redone.indexed + service.index.status().papers - redone.indexed, papers.length)
  assert.deepEqual(snapshot(liveFile), snapshot(referenceFile), 'after a crash mid-reconcile the result equals a clean build')
  const memory = await service.memory()
  assert(memory.usedHeapMb > 0)
  console.log(`  writer worker heap ${memory.usedHeapMb} MB used / ${memory.totalHeapMb} MB total, external ${memory.externalMb} MB`)

  // Publish → reconcile → sense write-back → withdraw, through the worker.
  const spot = service.index.db.prepare(`SELECT paper_id, block_key, sentence, start_cp, end_cp FROM occurrence
    WHERE paper_id = ? AND entry_id = 'w:address' AND surface = 'addressed' LIMIT 1`).get(papers[0])
  const generationBefore = service.index.generation
  const wrote = await service.index.writeSenseAnnotations([{ paperId: spot.paper_id, blockKey: spot.block_key, sentence: spot.sentence,
    start: spot.start_cp, end: spot.end_cp, entryId: 'w:address', senseId: 'w:address#s1' }], { source: 'agent', ruleVersion: 'agent-v1' })
  assert.equal(wrote.accepted, 1)
  assert.deepEqual([wrote.added, wrote.rejudged, wrote.same], [1, 0, 0], 'the worker passes the counts on')
  const refusedRow = { paperId: spot.paper_id, blockKey: spot.block_key, sentence: spot.sentence, start: spot.start_cp, end: spot.end_cp,
    entryId: 'w:address', senseId: 'w:address#s2' }
  const refusedByWorker = await service.index.writeSenseAnnotations([refusedRow], { source: 'agent', ruleVersion: 'agent-v1', allowRejudge: false })
  assert.deepEqual([refusedByWorker.accepted, refusedByWorker.rejected.map(item => item.reason)], [0, ['alreadyJudged']])
  assert(wrote.generation > generationBefore, 'the reply carries the generation after the commit')
  assert(service.index.generation >= wrote.generation, 'the read side knows it before the write resolves')
  assert.equal(service.index.db.prepare(`SELECT sense_id FROM occurrence WHERE paper_id = ? AND block_key = ? AND sentence = ?
    AND start_cp = ? AND entry_id = 'w:address'`).get(spot.paper_id, spot.block_key, spot.sentence, spot.start_cp).sense_id, 'w:address#s1')
  // BUB-557: a clear that lists legacy, through the worker, deletes the legacy annotation and leaves the Agent one.
  const legacySpot = service.index.db.prepare(`SELECT o.paper_id, o.block_key, o.sentence, o.start_cp, o.end_cp, o.entry_id, b.block_hash
    FROM occurrence o JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
    WHERE o.paper_id = ? AND o.sense_id IS NULL AND NOT (o.block_key = ? AND o.sentence = ? AND o.start_cp = ?) ORDER BY o.id LIMIT 1`)
    .get(papers[0], spot.block_key, spot.sentence, spot.start_cp)
  const legacyAnchor = { paperId: legacySpot.paper_id, blockKey: legacySpot.block_key, sentence: legacySpot.sentence, start: legacySpot.start_cp,
    end: legacySpot.end_cp, entryId: legacySpot.entry_id, blockHash: legacySpot.block_hash }
  const agentAnchor = { paperId: spot.paper_id, blockKey: spot.block_key, sentence: spot.sentence, start: spot.start_cp, end: spot.end_cp,
    entryId: 'w:address', blockHash: service.index.db.prepare('SELECT block_hash FROM block WHERE paper_id = ? AND block_key = ?')
      .get(spot.paper_id, spot.block_key).block_hash }
  const legacySense = `${legacySpot.entry_id}#s1`
  assert.equal((await service.index.writeSenseAnnotations([{ ...legacyAnchor, senseId: legacySense }], { source: 'legacy', ruleVersion: 'legacy-import' })).accepted, 1)
  const legacyPlan = planSenseMisfits(service.index.db, [legacyAnchor, agentAnchor], 'clear', { sources: ['legacy'] })
  assert.deepEqual([legacyPlan.rows, legacyPlan.rejected.map(item => item.reason)], [1, ['protectedSource']])
  const legacyClear = await service.index.writeSenseMisfits([legacyAnchor, agentAnchor], { action: 'clear', actor: 'owner:t', reason: 'BUB-557 worker',
    ruleVersion: 'form-class-1', sources: ['legacy'], expect: { rows: legacyPlan.rows, digest: legacyPlan.digest } })
  assert.equal(legacyClear.accepted, 1, 'the legacy row is cleared through the worker')
  const annotationSources = service.index.db.prepare('SELECT source FROM sense_annotation WHERE paper_id = ? ORDER BY source').all(papers[0])
    .map(row => row.source)
  assert.deepEqual(annotationSources, ['agent'], 'the Agent annotation stays, the legacy one is gone')
  // BUB-564: the dry run of name marks is computed in the worker, and its digest is what the write checks.
  const nameSpot = service.index.db.prepare(`SELECT o.surface FROM occurrence o WHERE o.paper_id = ? AND o.block_key = ? AND o.sentence = ? AND o.start_cp = ?
    AND o.end_cp = ?`).get(papers[0], legacySpot.block_key, legacySpot.sentence, legacySpot.start_cp, legacySpot.end_cp)
  const nameRow = { paperId: papers[0], blockKey: legacySpot.block_key, sentence: legacySpot.sentence, start: legacySpot.start_cp, end: legacySpot.end_cp,
    surface: nameSpot.surface, blockHash: legacySpot.block_hash, kind: 'person' }
  const namePlan = await service.index.planNameMarks([nameRow, { ...nameRow, start: 0, end: 9999 }], { action: 'mark', ruleVersion: 'names-t1' })
  assert.deepEqual([namePlan.rows, namePlan.rejected.map(item => item.reason), 'accepted' in namePlan], [1, ['surfaceMismatch'], false])
  const named = await service.index.writeNameMarks([nameRow], { action: 'mark', actor: 'owner:t', reason: 'BUB-564 worker', ruleVersion: 'names-t1',
    expect: { rows: namePlan.rows, digest: namePlan.digest } })
  assert.equal(named.accepted, 1, 'the write accepts the digest planned in the worker')
  const unnamePlan = await service.index.planNameMarks(null, { action: 'revoke', ruleVersion: 'names-t1' })
  assert.equal((await service.index.writeNameMarks(null, { action: 'revoke', actor: 'owner:t', reason: 'undo', ruleVersion: 'names-t1',
    expect: { rows: unnamePlan.rows, digest: unnamePlan.digest } })).accepted, 1)
  // A judged place turned into a name and back, through the worker: the undo looks the old sense up in the entry files.
  const entryFile = path.join(root, 'server', 'paper-dictionary', 'otter-data', 'entries', 'w-address.json')
  mkdirSync(path.dirname(entryFile), { recursive: true })
  writeFileSync(entryFile, JSON.stringify({ senses: [{ senseId: 'w:address#s1' }] }))
  const senseAt = () => service.index.db.prepare(`SELECT sense_id, sense_source FROM occurrence WHERE paper_id = ? AND block_key = ? AND sentence = ?
    AND start_cp = ? AND entry_id = 'w:address'`).get(spot.paper_id, spot.block_key, spot.sentence, spot.start_cp)
  const judgedAs = { ...senseAt() }
  const swap = { ...agentAnchor, surface: 'addressed', kind: 'person', old: 'w:address#s1' }
  const swapPlan = await service.index.planNameMarks([swap], { action: 'replace', ruleVersion: 'names-t2' })
  const generationThen = service.index.generation
  const swapped = await service.index.writeNameMarks([swap], { action: 'replace', actor: 'owner:t', reason: 'BUB-564 worker', ruleVersion: 'names-t2',
    expect: { rows: swapPlan.rows, digest: swapPlan.digest } })
  assert.deepEqual([swapped.accepted, senseAt().sense_id], [1, null])
  assert(service.index.generation > generationThen, 'the read side knows the replaced sense')
  const swapUndo = await service.index.planNameMarks(null, { action: 'revoke', ruleVersion: 'names-t2' })
  assert.deepEqual([swapUndo.rows, swapUndo.notRestored], [1, []])
  await service.index.writeNameMarks(null, { action: 'revoke', actor: 'owner:t', reason: 'undo', ruleVersion: 'names-t2',
    expect: { rows: swapUndo.rows, digest: swapUndo.digest } })
  assert.deepEqual({ ...senseAt() }, judgedAs)
  rmSync(entryFile)
  // BUB-561: a sense move through the worker: planned there from the moves file, executed with the dry run's digest.
  const movesFile = path.join(root, 'server', 'paper-dictionary', 'otter-data', 'sense-moves.json')
  mkdirSync(path.dirname(movesFile), { recursive: true })
  writeFileSync(movesFile, JSON.stringify({ moves: { 'w:address#s1': 'w:address#s2' }, rehome: {} }))
  const move = { action: 'move', actor: 'owner:t', reason: 'BUB-561 worker', ruleVersion: 'sense-moves-t1', maxPapers: 15 }
  const movePlan = await service.index.senseMoves({ ...move, dryRun: true })
  assert.deepEqual([movePlan.rows, movePlan.counts.outcomes], [1, { merged: 1 }])
  await assert.rejects(service.index.senseMoves({ ...move, expect: { rows: 2, digest: movePlan.digest } }),
    error => error.status === 409 && error.code === 'OTTER_SENSE_MOVE_PLAN_CHANGED', 'the refusal keeps its status through the worker')
  const moveDone = await service.index.senseMoves({ ...move, expect: { rows: movePlan.rows, digest: movePlan.digest } })
  assert.deepEqual([moveDone.accepted, moveDone.rematch], [1, []])
  assert.equal(service.index.db.prepare(`SELECT sense_id FROM occurrence WHERE paper_id = ? AND block_key = ? AND sentence = ?
    AND start_cp = ? AND entry_id = 'w:address'`).get(spot.paper_id, spot.block_key, spot.sentence, spot.start_cp).sense_id, 'w:address#s2')
  rmSync(movesFile)
  await service.reconcile()
  writePaper('paper-gaokao-2024-w5')
  publishTo('paper-gaokao-2024-w5', 'v1')
  // Sense writes sent while the worker writes the new paper wait in its queue: none answers 503.
  const duringPaper = []
  let paperDone = false
  const writing = service.reconcile().finally(() => { paperDone = true })
  while (!paperDone && duringPaper.length < 50) {
    duringPaper.push(service.index.writeSenseAnnotations([], { source: 'agent' }).then(result => result.generation, error => error.code))
    await wait(5)
  }
  await writing
  const queuedResults = await Promise.all(duringPaper)
  assert(queuedResults.length > 1 && queuedResults.every(Number.isInteger), `queued writes through the worker: ${queuedResults}`)
  service.schedule(10)
  await until(() => service.index.status().papers === papers.length + 1, 'the reconcile after a publish')
  // A reconcile asked for while one runs gets the running one: let the scheduled one finish first.
  await service.reconcile()
  publishTo(papers[0], null)
  assert.deepEqual(await service.reconcile(), { indexed: 0, removed: 1, failed: 0, skipped: 0 }, 'a withdrawal')
  assert.equal(service.index.db.prepare('SELECT COUNT(*) AS n FROM occurrence WHERE paper_id = ?').get(papers[0]).n, 0)
  assert.equal(service.index.db.prepare('SELECT COUNT(*) AS n FROM sense_annotation WHERE paper_id = ?').get(papers[0]).n, 1,
    'the sense annotation stays for a republish')

  // Stopping in the middle of a reconcile ends it at a step boundary and rolls back; nothing half-written stays.
  for (const paperId of ['paper-gaokao-2019-w6', 'paper-gaokao-2020-w7']) {
    writePaper(paperId)
    publishTo(paperId, 'v1')
  }
  const ending = service.reconcile().then(value => value, error => error)
  await wait(30)
  const stopStarted = Date.now()
  await service.stop()
  assert(Date.now() - stopStarted < 10_000, 'stop settles within 10 s')
  await ending
  const after = new DatabaseSync(liveFile, { readOnly: true })
  assert.equal(after.prepare('SELECT COUNT(*) AS n FROM occurrence WHERE paper_id NOT IN (SELECT paper_id FROM paper_index)').get().n, 0,
    'no rows of a paper whose write was rolled back')
  assert.equal(after.prepare("SELECT COUNT(*) AS n FROM paper_index WHERE status = 'failed'").get().n, 0, 'a stop is not a failed paper')
  after.close()
  await assert.rejects(service.index.writeSenseAnnotations([], { source: 'agent' }), /not ready|stopping/u, 'no writes after stop')

  // The queue has a cap and requests a deadline: both answer 503.
  const capped = createOtterIndexService({ ...base, maxPending: 1 })
  const firstWrite = capped.index.writeSenseAnnotations([], { source: 'agent' })
  await assert.rejects(capped.index.writeSenseAnnotations([], { source: 'agent' }),
    error => error.code === 'OTTER_WRITER_BUSY' && error.status === 503, 'past the cap')
  assert.equal((await firstWrite).accepted, 0)
  await capped.stop()
  const slow = createOtterIndexService({ ...base, requestTimeoutMs: 1 })
  await assert.rejects(slow.index.writeSenseAnnotations([], { source: 'agent' }),
    error => error.code === 'OTTER_WRITER_TIMEOUT' && error.status === 503, 'past the deadline')
  await slow.stop()

  // Crashes in a row: restarts stop after the cap, reads go on, writes answer 503, the alert watcher hears of it.
  const fragile = createOtterIndexService({ ...base, restartDelaysMs: [10, 10] })
  for (let crash = 0; crash < 2; crash++) {
    if (crash === 0) await fragile.memory()
    await until(() => fragile.writerState().running, 'a running worker')
    await fragile.terminateWorkerForTest()
    await until(() => !fragile.writerState().running, 'the worker to end')
  }
  await wait(50)
  assert.equal(fragile.writerState().gaveUp, true)
  assert.match(healthConditions().find(item => item.key === 'otter-writer')?.text ?? '', /写入线程/u)
  assert(fragile.index.status().papers > 0, 'reads go on')
  await assert.rejects(fragile.index.writeSenseAnnotations([], { source: 'agent' }), error => error.code === 'OTTER_WRITER_DOWN' && error.status === 503)
  await fragile.stop()
  assert(!healthConditions().some(item => item.key === 'otter-writer'), 'stopping clears the condition')

  // A script that only imports api.mjs (which starts the service) must still exit on its own; a reply that is
  // awaited keeps the process up until it comes.
  // A file, not --eval: the worker inherits execArgv, and --input-type breaks its own entry point.
  const childFile = path.join(root, 'lifetime-child.mjs')
  writeFileSync(childFile, `
    const { createOtterIndexService } = await import(${JSON.stringify(new URL('../server/paper-dictionary/otterService.mjs', import.meta.url).href)})
    const service = createOtterIndexService(${JSON.stringify({ rootDir: root, paperAssetsDir: root, bankDbPath: bankFile,
      env: { QUESTION_BANK_OTTER_INDEX_PATH: lifetimeFile }, loadPaperModule, quietWorker: true })})
    service.start()
    if (process.argv[2] === 'await') {
      const result = await service.reconcile().then(value => 'indexed ' + value.indexed, error => 'failed ' + error.message)
      console.log('settled', result)
    } else {
      console.log('running', service.writerState().running)
    }
  `)
  const child = mode => execFileSync(process.execPath, [childFile, mode], { encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'ignore'] })
  const started = Date.now()
  assert.match(child('start'), /^running true$/m, 'the worker was up')
  assert(Date.now() - started < 30_000, 'a started service does not hold the process open')
  assert.match(child('await'), /^settled /m, 'an awaited reconcile keeps the process up until its reply')
  console.log('ok otter writer worker: crash mid-reconcile equals a clean build, publish/sense/withdraw flow, stop, cap, deadline, restart cap, process lifetime')
}

// ---- read switch (contract §8.3): the entry badge, the board and the passages from the side tables ----
// Returns [op, args, result] triples the worker must answer the same way.
async function verifyReads(file, rootDir) {
  const index = openOtterIndex({ filePath: file, readOnly: true })
  try {
    assert.equal(index.tablesReady(), true, 'the reconcile filled the list tables')
    const reads = createOtterReads({ rootDir, levels: new Map(), pause: async () => {} })
    const raw = sql => index.db.prepare(sql).all()
    const staff = { staff: true }
    // Summary: the stored counts, the gaokao papers the entry is in and its option hits.
    const summary = reads.summary(index, { entryIds: ['w:address'], ...staff })
    // What students read: representatives in passages, transcripts and options; no stems, answers or ambiguous places.
    const read = raw(`SELECT p.tier, COUNT(*) AS n, COUNT(DISTINCT o.paper_id) AS papers, SUM(o.role = 'option') AS options
      FROM occurrence o JOIN paper_index p ON p.paper_id = o.paper_id
      WHERE o.entry_id = 'w:address' AND o.rep_all = 1 AND o.ambiguous = 0 AND o.role IN ('passage', 'option') GROUP BY p.tier`)
    const stat = { gaokao: read.find(row => row.tier === 'gaokao')?.n ?? 0, mock: read.find(row => row.tier === 'mock')?.n ?? 0 }
    const stems = raw("SELECT COUNT(*) AS n FROM occurrence WHERE entry_id = 'w:address' AND role = 'stem' AND rep_all = 1")[0].n
    const counts = summary.entries['w:address'].counts
    assert.equal(counts.real, stat.gaokao)
    assert.equal(counts.mock, stat.mock)
    assert.equal(counts.options, read.find(row => row.tier === 'gaokao')?.options ?? 0)
    assert(stems > 0, 'the fixture has stems, which are left out')
    const gaokaoPapers = read.find(row => row.tier === 'gaokao')?.papers ?? 0
    assert.equal(counts.papers, gaokaoPapers)
    assert(counts.papers > 0 && counts.papers <= 3, JSON.stringify(counts))
    assert.equal(summary.realPapers, 3, 'staff see the three staff gaokao papers')
    const known = raw("SELECT DISTINCT year FROM paper_index WHERE tier = 'gaokao' AND year IS NOT NULL").map(item => item.year)
    assert.deepEqual(summary.years, Array.from({ length: Math.max(...known) - Math.min(...known) + 1 }, (_, i) => Math.min(...known) + i))
    // Students see no staff paper: no counts, no papers (the empty state is the frontend's).
    const student = reads.summary(index, { entryIds: ['w:address'] })
    assert.equal(student.realPapers, 0)
    assert.equal(student.entries['w:address'].counts.real, 0)
    assert.equal(summary.entries['w:address'].senseUses, undefined, 'only when asked')
    verifySenseUses(file, rootDir)
    // The board is built an entry at a time, so the worker can answer a word lookup between any two (BUB-653).
    const boardSteps = index.boardRowsSteps({ viewer: staff })
    let boardStep = boardSteps.next()
    let pauses = 0
    for (; !boardStep.done; boardStep = boardSteps.next()) pauses += 1
    assert(pauses >= boardStep.value.rows.length && pauses > 0, `${pauses} pauses for ${boardStep.value.rows.length} entries`)
    // Board: the same page shape as the git version.
    const board = await reads.board(index, { query: { sort: 'real', level: 'all', q: 'address' }, ...staff })
    const row = board.items.find(item => item.entryId === 'w:address')
    assert(row && row.counts.real === stat.gaokao && row.rank >= 1 && ['word', 'phrase'].includes(row.kind), JSON.stringify(board).slice(0, 400))
    assert.equal(board.realPapers, 3)
    const studentBoard = await reads.board(index, { query: { sort: 'real', level: 'all' } })
    assert.equal(studentBoard.total, 0, 'nothing counted for students while every paper is staff')
    // Passages: real papers first, newer first; every sentence highlights the entry.
    const passages = reads.passages(index, { entryId: 'w:address', ...staff })
    assert(passages.total > 0 && passages.groups.length === Math.min(passages.total, 50))
    const years = passages.groups.map(group => (group.source === 'real' ? 0 : 1) * 1e4 - (group.year ?? 0))
    assert.deepEqual(years, [...years].sort((a, b) => a - b), 'real first, newer first')
    for (const group of passages.groups) {
      assert(group.places.length >= 1 && group.places.length <= 5)
      for (const place of group.places) {
        const points = [...place.sentenceText]
        assert(place.highlightRanges?.length, JSON.stringify(place))
        for (const [a, b] of place.highlightRanges) assert.match(points.slice(a, b).join(''), /^address/i, JSON.stringify(place))
      }
    }
    assert.equal(passages.facets.source.real + passages.facets.source.mock, passages.total)
    assert.equal(counts.mockGroups, passages.facets.source.mock, 'the badge counts mock groups as the 模拟 filter does (BUB-523)')
    assert.equal(reads.passages(index, { entryId: 'w:address', senseId: 'w:address#s99', ...staff }).total, 0, 'a sense with no place keeps no group')
    const realOnly = reads.passages(index, { entryId: 'w:address', source: 'real', ...staff })
    assert(realOnly.groups.every(group => group.source === 'real') && realOnly.total === passages.facets.source.real)
    assert.equal(reads.passages(index, { entryId: 'w:address' }).total, 0, 'students see no staff passage')
    // Question stems are not what students read: a group counts only its passage and option places, a group where the
    // entry is only in stems is not listed, its paper is not counted, and no listed place is a stem.
    const stemEntry = raw(`SELECT entry_id FROM occurrence WHERE rep_all = 1 AND ambiguous = 0 AND role = 'stem'
      GROUP BY entry_id ORDER BY COUNT(*) DESC, entry_id LIMIT 1`)[0]?.entry_id
    assert(stemEntry, 'the fixture has words in question stems')
    const readGroups = new Map(raw(`SELECT paper_id || '/' || group_id AS k, COUNT(*) AS n FROM occurrence
      WHERE entry_id = '${stemEntry}' AND rep_all = 1 AND ambiguous = 0 AND role IN ('passage', 'option') GROUP BY paper_id, group_id`)
      .map(item => [item.k, item.n]))
    const stemPassages = reads.passages(index, { entryId: stemEntry, ...staff })
    assert.equal(stemPassages.total, readGroups.size, `${stemEntry}: groups with something to read`)
    for (const group of stemPassages.groups) {
      assert.equal(group.hits, readGroups.get(`${group.paperId}/${group.groupId}`), `${stemEntry}: ${group.groupId}`)
      for (const place of group.places) assert(['passage', 'option'].includes(place.role), JSON.stringify(place))
    }
    const stemPapers = raw(`SELECT COUNT(DISTINCT o.paper_id) AS n FROM occurrence o JOIN paper_index p ON p.paper_id = o.paper_id
      WHERE o.entry_id = '${stemEntry}' AND p.tier = 'gaokao' AND o.rep_all = 1 AND o.ambiguous = 0 AND o.role IN ('passage', 'option')`)[0].n
    assert.equal(reads.summary(index, { entryIds: [stemEntry], ...staff }).entries[stemEntry].counts.papers, stemPapers, stemEntry)
    // 卷面点词（otterAt）：按（题组, 定位, 块哈希, 块内 code point）取这一段的行；哈希对不上 stale，学生看不到员工卷 hidden。
    const place = raw(`SELECT o.paper_id, o.sentence_start, o.start_cp, o.end_cp, o.entry_id, b.group_id, b.locator, b.block_hash
      FROM occurrence o JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
      WHERE o.entry_id = 'w:address' AND b.block_kind = 'paragraph' ORDER BY o.paper_id, o.id LIMIT 1`)[0]
    const span = { groupId: place.group_id, locator: place.locator, blockHash: place.block_hash,
      from: place.sentence_start + place.start_cp, to: place.sentence_start + place.end_cp }
    const at = reads.at(index, { paperId: place.paper_id, spans: [span], ...staff })
    assert.equal(at.state, 'ok')
    assert(at.spans[0].rows.some(row => row.entryId === 'w:address' && row.sentenceStart + row.start === span.from), JSON.stringify(at))
    assert.equal(reads.at(index, { paperId: place.paper_id, spans: [{ ...span, blockHash: 'moved' }], ...staff }).spans[0].state, 'stale')
    assert.equal(reads.at(index, { paperId: place.paper_id, spans: [{ ...span, locator: 'nowhere' }], ...staff }).spans[0].state, 'noBlock')
    const studentAt = reads.at(index, { paperId: place.paper_id, spans: [span] })
    assert.equal(studentAt.state, raw(`SELECT visibility FROM paper_index WHERE paper_id = '${place.paper_id}'`)[0].visibility === 'public' ? 'ok' : 'hidden')
    assert.equal(reads.at(index, { paperId: 'paper-not-indexed', spans: [span], ...staff }).state, 'notIndexed')
    console.log('ok otter reads: summary, board and passages from the side tables, per audience, in the git shapes')
    return [
      ['otterAt', { paperId: place.paper_id, spans: [span], ...staff }, at],
      ['nameNear', { paperId: place.paper_id, groupId: place.group_id, word: 'address', before: '', after: '', ...staff }, { nameMark: null, phrase: null }],
      ['otterSummary', { entryIds: ['w:address'], ...staff }, summary],
      ['otterBoard', { query: { sort: 'real', level: 'all', q: 'address' }, ...staff }, board],
      ['otterPassages', { entryId: 'w:address', ...staff }, passages],
      ['otterSummary', { entryIds: ['w:address'] }, student],
    ]
  } finally {
    index.close()
  }
}

// BUB-552：各义项已判的卷数、次数。在库的副本上判几处，和直接数出现行的结果对；学生自己的次数里没有未公开的卷。
function verifySenseUses(file, rootDir) {
  const copy = path.join(rootDir, 'sense-uses.sqlite')
  copyFileSync(file, copy)
  const index = openOtterIndex({ filePath: copy })
  try {
    const raw = sql => index.db.prepare(sql).all()
    const places = raw("SELECT * FROM occurrence WHERE entry_id = 'w:address' AND rep_all = 1 AND ambiguous = 0 AND role IN ('passage', 'option') ORDER BY id")
    const wrote = index.writeSenseAnnotations(places.map((row, at) => ({ paperId: row.paper_id, blockKey: row.block_key, sentence: row.sentence,
      start: row.start_cp, end: row.end_cp, surface: row.surface, entryId: row.entry_id, senseId: `w:address#s${at % 3 ? 1 : 2}` })), { source: 'agent' })
    assert.equal(wrote.accepted, places.length, JSON.stringify(wrote.rejected))
    const uses = (viewer, root = rootDir, entryId = 'w:address') => createOtterReads({ rootDir: root, levels: new Map() })
      .summary(index, { entryIds: [entryId], senses: true, ...viewer }).entries[entryId]
    const expected = Object.fromEntries(raw(`SELECT o.sense_id AS s, SUM(p.tier = 'gaokao') AS gaokao, SUM(p.tier <> 'gaokao') AS mock,
        COUNT(DISTINCT CASE WHEN p.tier = 'gaokao' THEN o.paper_id END) AS gaokaoPapers,
        COUNT(DISTINCT CASE WHEN p.tier <> 'gaokao' THEN o.paper_id END) AS mockPapers
      FROM occurrence o JOIN paper_index p ON p.paper_id = o.paper_id
      WHERE o.entry_id = 'w:address' AND o.rep_all = 1 AND o.ambiguous = 0 AND o.role IN ('passage', 'option') AND o.sense_id IS NOT NULL GROUP BY 1`)
      .map(({ s, ...item }) => [s, item]))
    assert.equal(Object.keys(expected).length, 2)
    const { senseUses } = uses({ staff: true })
    assert.deepEqual(senseUses.all, expected)
    assert.deepEqual(senseUses.own, Object.fromEntries(Object.entries(expected).map(([s, { gaokao, mock }]) => [s, { gaokao, mock }])))
    assert.deepEqual(uses({}).senseUses, { all: expected, own: {} }, 'every paper is staff: a student counts none of it')
    const the = uses({ staff: true }, path.resolve(import.meta.dirname, '..'), 'w:the')
    assert(the.counts && !the.senseUses, 'function words are not judged place by place, so they are not read')
    console.log('ok otter reads: judged papers and hits per sense, the student count without staff papers (BUB-552)')
  } finally {
    index.close()
  }
}

// BUB-653：按「词条 + 卷」查出现行的语句必须走词条的索引。侧库没有 sqlite_stat1，带 ORDER BY 时 SQLite 会改选 occurrence_paper，
// 把整份卷的行读一遍；词条页「在卷子里」每个词条最多读 50 份卷，生产冷盘 6–8 秒，点词排在它后面。
// 这里截下读接口真正执行的每条语句，逐条看查询计划，新写的语句也管得到。
function verifyEntryPaperPlans(file) {
  const index = openOtterIndex({ filePath: file, readOnly: true })
  const prepare = DatabaseSync.prototype.prepare
  const statements = new Set()
  try {
    DatabaseSync.prototype.prepare = function (sql) { statements.add(sql); return prepare.call(this, sql) }
    for (const viewer of [{ staff: true }, { staff: false }]) {
      const page = index.entryPassageGroups('w:address', { viewer })
      if (viewer.staff) assert(page.groups.length > 0, 'the fixture entry is in some papers')
      for (const senseId of Object.keys(page.facets.senses).slice(0, 1)) index.entryPassageGroups('w:address', { viewer, senseId })
      index.listEntryPassagesFast('w:address', { viewer })
      index.listEntryOccurrencesFast('w:address', { viewer })
      index.entrySummaries(['w:address'], { viewer })
    }
  } finally {
    DatabaseSync.prototype.prepare = prepare
  }
  try {
    const perPaper = [...statements].filter(sql => /FROM occurrence\b/.test(sql) && /entry_id = \?/.test(sql) && /paper_id = \?/.test(sql))
    assert(perPaper.length >= 2, `statements per entry and paper were captured: ${[...statements].length}`)
    for (const sql of perPaper) {
      const plan = index.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...Array((sql.match(/\?/g) ?? []).length).fill(null)).map(row => row.detail).join(' / ')
      assert(!/occurrence_paper|SCAN/.test(plan), `reads a whole paper for one entry: ${plan}\n${sql}`)
    }
    console.log(`ok otter reads: ${perPaper.length} per-entry-per-paper statements go through the entry index`)
  } finally {
    index.close()
  }
}

// 规划 12-16（that is 上线后没重建）：匹配器读到的词条字段都必须进 matchKeysFor 的指纹。
// 用 Proxy 记下编译匹配器和匹配一份卷时读到的每个字段路径；每条路径要么在 FINGERPRINTED（下面逐条改它、断言指纹变），
// 要么在 NOT_MATCHING（只被整对象展开复制、不影响匹配）。匹配器新读一个字段而这里没登记，就报错。
function verifyMatcherFieldsFingerprinted(real) {
  const reads = new Set()
  const wrap = (value, at) => {
    if (value === null || typeof value !== 'object') return value
    return new Proxy(value, { get(target, key, receiver) {
      const got = Reflect.get(target, key, receiver)
      if (typeof key === 'symbol' || typeof got === 'function' || key === 'toJSON') return got
      const isItem = Array.isArray(target) && /^\d+$/.test(key)
      if (Array.isArray(target) && key === 'length') return got
      const next = isItem ? `${at}[]` : `${at}.${key}`
      reads.add(next)
      return wrap(got, next)
    } })
  }
  const entries = new Map([...real].map(([id, entry]) => [id, wrap(entry, 'entry')]))
  entries.sharedForms = real.sharedForms
  const match = createIndexMatcher(entries)
  buildPaperIndex({ paperId: 'paper-fp-fields', title: 'fp', versionName: 'v1', publicationDigest: 'sha256:fp', visibility: 'staff',
    tier: 'mock', year: 2026, groups: [{ groupId: 'group:fp:reading-a', groupType: 'reading', passage: { paragraphs: [
      { paragraphId: 'block:fp:reading-a:1', text: 'That is, we look forward to it. A system that is gaining looks after the leaves and left.' }] },
    questions: [] }] }, { match })
  const keyOf = (map, id) => matchKeysFor(map).get(id)?.fp
  // withId：一起给指纹看的单词词条（展开变形要有动词词条）。
  const changes = (id, edit, withId) => {
    const entry = real.get(id)
    assert(entry, id)
    const others = withId ? [[withId, real.get(withId)]] : []
    return keyOf(new Map([[id, entry], ...others]), id) !== keyOf(new Map([[id, edit(structuredClone(entry))], ...others]), id)
  }
  const FINGERPRINTED = {
    'entry.kind': () => changes('w:look', entry => ({ ...entry, kind: 'phrase' })),
    'entry.headword': () => changes('w:look', entry => ({ ...entry, headword: 'lookz' })),
    'entry.variants': () => changes('w:look', entry => ({ ...entry, variants: [...entry.variants, 'lookz'] })),
    'entry.forms[].form': () => changes('w:look', entry => ({ ...entry, forms: [...entry.forms, { form: 'lookz', tags: [] }] })),
    'entry.forms[].tags': () => changes('w:so-that', entry => ({ ...entry, forms: entry.forms.map(form => ({ ...form, tags: [] })) }))
      // 单词的名词复数标签：短语的宾语护栏看它（takes the good food and abandons on）。
      && changes('w:abandon', entry => ({ ...entry, forms: entry.forms.map(form => ({ ...form, tags: form.tags.filter(tag => tag !== 'plural') })) })),
    'entry.pattern.alternatives': () => changes('w:look-forward-to', entry => ({ ...entry,
      pattern: { ...entry.pattern, alternatives: [...entry.pattern.alternatives, ['look', 'ahead', 'to']] } })),
    'entry.pattern.inflects': () => changes('w:shake-off', entry => ({ ...entry, pattern: { ...entry.pattern, inflects: undefined } }), 'w:shake'),
    'entry.pattern.modifiers': () => changes('w:pay-attention', entry => ({ ...entry, pattern: { ...entry.pattern, modifiers: undefined } })),
    'entry.pattern.swaps': () => changes('w:fill-the-gap', entry => ({ ...entry, pattern: { ...entry.pattern, swaps: { fill: ['plug'] } } })),
    'entry.pattern.tokens': () => changes('w:pay-attention', entry => ({ ...entry, pattern: { ...entry.pattern, tokens: ['pay', 'x', 'attention'] } })),
    'entry.pattern.contexts': () => changes('w:kind-of', entry => ({ ...entry, pattern: { ...entry.pattern, contexts: undefined } })),
    'entry.pattern.plain': () => changes('w:focus-on', entry => ({ ...entry, pattern: { ...entry.pattern, plain: undefined } })),
    'entry.pattern.separable': () => changes('w:switch-off', entry => ({ ...entry, pattern: { ...entry.pattern, separable: false } })),
    'entry.pattern.registeredOnly': () => changes('w:hold-in', entry => ({ ...entry, pattern: { ...entry.pattern, registeredOnly: undefined } })),
    'entry.pattern.noObject': () => changes('w:lie-down', entry => ({ ...entry, pattern: { ...entry.pattern, noObject: undefined } }), 'w:lie'),
    'entry.pattern.gap': () => changes('w:be-used-to', entry => ({ ...entry, pattern: { ...entry.pattern, gap: undefined } })),
    'entry.pattern.contracted': () => changes('w:be-used-to', entry => ({ ...entry, pattern: { ...entry.pattern, contracted: undefined } })),
    'entry.redirectMatch': () => changes('w:big-deal', entry => ({ ...entry, redirectTo: 'w:deal-with', redirectMatch: true })),
    'entry.pattern.followedBy': () => changes('w:that-is', entry => ({ ...entry, pattern: { ...entry.pattern, followedBy: undefined } })),
    // 下面四个只决定单词进不进索引：进不进就是有没有 key。
    'entry.lists': () => changes('w:look', entry => ({ ...entry, lists: [] })),
    'entry.textbookLists': () => changes('w:look', entry => ({ ...entry, lists: [], textbookLists: ['x'] })) !== changes('w:look', entry => ({ ...entry, lists: [] })),
    'entry.curriculumRoot': () => changes('w:look', entry => ({ ...entry, lists: [], curriculumRoot: true })) !== changes('w:look', entry => ({ ...entry, lists: [] })),
    'entry.indexTier': () => changes('w:look', entry => ({ ...entry, lists: [], indexTier: 'derived' })) !== changes('w:look', entry => ({ ...entry, lists: [] })),
    'entry.redirectTo': () => changes('w:look', entry => ({ ...entry, redirectTo: 'w:see' })),
  }
  {
    // BUB-611：「动词＋小品词 / 介词」的首词兼不兼名词、复数是不是也算变形、同词条有没有动词变形、是不是跑走掉躺，变了都要重配。
    const retag = (id, keep) => { const entry = structuredClone(real.get(id)); entry.forms = entry.forms.map(form => ({ ...form, tags: form.tags.filter(keep) })); return entry }
    const pairKey = (word, phrase) => keyOf(new Map([[word.entryId, word], [phrase.entryId, phrase]]), phrase.entryId)
    const phrase = real.get('w:result-in')
    assert.notEqual(pairKey(real.get('w:result'), phrase), pairKey(retag('w:result', tag => tag !== 'plural'), phrase), 'the noun plural of the head word reaches the phrase fingerprint')
    assert.notEqual(pairKey(real.get('w:result'), phrase), pairKey(retag('w:result', tag => !['past', 'participle', 'third-person'].includes(tag)), phrase), 'the verb forms of the head word reach the phrase fingerprint')
    const walk = real.get('w:run-down')
    assert.notEqual(pairKey(real.get('w:run'), walk), pairKey(real.get('w:run'), { ...walk, pattern: { ...walk.pattern, tokens: ['cut', 'down'] } }), 'a move verb reaches the phrase fingerprint')
  }
  {
    // hands 的复数标签决定 hand {sth} in 的护栏（her hands got covered in …），标签变了这个短语的指纹也要变。
    const untagged = structuredClone(real.get('w:hand'))
    untagged.forms = untagged.forms.map(form => ({ ...form, tags: form.tags.filter(tag => tag !== 'plural') }))
    const pair = hand => new Map([['w:hand', hand], ['w:hand-in', real.get('w:hand-in')]])
    assert.notEqual(keyOf(pair(real.get('w:hand')), 'w:hand-in'), keyOf(pair(untagged), 'w:hand-in'), 'a plural tag of the first word reaches the phrase fingerprint')
  }
  {
    // 宾语和前后文条件看一个词是不是动词（有没有 -ing 变形）：变了，这个词自己的指纹要变，含它的卷重配。
    const noun = structuredClone(real.get('w:walk'))
    noun.forms = noun.forms.filter(({ form }) => !form.endsWith('ing'))
    const [was, now] = [real.get('w:walk'), noun].map(walk => matchKeysFor(new Map([['w:walk', walk]])))
    assert.notEqual(was.get('w:walk').fp, now.get('w:walk').fp, 'verbhood reaches the word fingerprint')
    assert(changedMatchKeys(was, now).sets.some(set => set.length === 1 && set[0] === 'walk'), 'and papers with the headword are rebuilt')
  }
  {
    // have a look 的护栏看全部动词变形（had seen a funny look）：别的动词的 participle 标签变了，它的指纹也要变。
    const untagged = structuredClone(real.get('w:see'))
    untagged.forms = untagged.forms.map(form => ({ ...form, tags: form.tags.filter(tag => !['past', 'participle'].includes(tag)) }))
    const pair = see => new Map([['w:see', see], ['w:have', real.get('w:have')], ['w:have-a-look', real.get('w:have-a-look')]])
    assert.notEqual(keyOf(pair(real.get('w:see')), 'w:have-a-look'), keyOf(pair(untagged), 'w:have-a-look'), 'verb form tags reach the fingerprint of have + modifiers')
  }
  const NOT_MATCHING = new Set(['entry.entryId', 'entry.version', 'entry.yiwuLists', 'entry.yiwuLists[]'])
  const covered = at => NOT_MATCHING.has(at) || Object.keys(FINGERPRINTED).some(path => path === at || at.startsWith(`${path}.`)
    || at.startsWith(`${path}[`) || path.startsWith(`${at}.`) || path.startsWith(`${at}[`))
  const missing = [...reads].filter(at => !covered(at))
  assert.deepEqual(missing, [], `the matcher reads entry fields the fingerprint does not cover (add them to matchKeysSteps and FINGERPRINTED): ${missing.join(', ')}`)
  for (const [at, check] of Object.entries(FINGERPRINTED)) assert(check(), `changing ${at} changes the entry's fingerprint`)
  assert(reads.has('entry.pattern.followedBy'), 'match-time reads are recorded too')
  // BUB-518：义项的 form（分词形容词义显示用的 interested/engaged）只给卡片，匹配器不读义项，加它不触发重建。
  assert(![...reads].some(at => at.startsWith('entry.senses')), 'the matcher reads no sense field (sense.form is display-only)')
  console.log(`ok otter fingerprint covers every entry field the matcher reads (${reads.size} paths)`)
}
