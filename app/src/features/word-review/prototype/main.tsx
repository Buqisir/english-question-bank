import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../../../index.css'
import '../../../App.css'
import { WordReviewPage, type GlossLang, type ReviewCardData } from '../WordReviewPage.tsx'

// 原型用的假数据：句子和出处是獭獭词典里真实的真题例句；越南语、印尼语、西班牙语释义是示意稿，未经母语者审。
const cards: ReviewCardData[] = [
  {
    id: 'address-s2',
    kind: 'recognize',
    headword: 'address',
    ipa: '/əˈdres/',
    pos: 'v.',
    sentence: 'This absorbing new book by Catriona Campbell is a practical roadmap addressing the challenges posed by the forthcoming AI revolution.',
    target: { start: 68, end: 78 },
    source: '2024 新课标 II 卷 · 阅读 D',
    glosses: {
      'zh-Hans': '着手处理（问题）；专门谈到（议题）',
      en: 'to start dealing with a problem',
      vi: 'giải quyết (vấn đề)',
      id: 'menangani (masalah)',
      es: 'abordar (un problema)',
    },
    next: { again: '10 分钟', good: '3 天' },
  },
  {
    id: 'arrive-s2',
    kind: 'recognize',
    headword: 'arrive',
    ipa: '/əˈraɪv/',
    pos: 'v.',
    sentence: 'When the tiny creature arrived on January 31, she became the 40th black rhino to be born at the reserve.',
    target: { start: 23, end: 30 },
    source: '2021 全国甲卷 · 阅读 B',
    glosses: { 'zh-Hans': '出生；问世', en: 'to be born', vi: 'chào đời', es: 'nacer' },
    next: { again: '10 分钟', good: '4 天' },
  },
  {
    id: 'observe-s1',
    kind: 'cloze',
    headword: 'observe',
    ipa: '/əbˈzɜːv/',
    pos: 'v.',
    sentence: 'When John Todd was a child, he loved to explore the woods around his house, observing how nature solved problems.',
    target: { start: 76, end: 85 },
    source: '2023 新课标 I 卷 · 阅读 B',
    glosses: { 'zh-Hans': '观察', en: 'to watch carefully', vi: 'quan sát', id: 'mengamati', es: 'observar' },
    next: { again: '1 天', good: '24 天' },
  },
]

const params = new URLSearchParams(window.location.search)
const state = params.get('state') || 'front'
const lang = (params.get('lang') || 'vi') as GlossLang
const startIndex = Number(params.get('card') || 0)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <WordReviewPage
      cards={cards}
      index={startIndex}
      flipped={state === 'back'}
      done={state === 'done'}
      lang={lang}
      showChinese={params.get('zh') !== '0'}
      uiLang={params.get('ui') === 'vi' ? 'vi' : 'zh'}
    />
  </StrictMode>,
)
