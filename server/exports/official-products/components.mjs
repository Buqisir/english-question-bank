// Official products (獭石讲义, 獭石周读) print with the teacher-analysis
// components (../companion-analysis/components.mjs) plus the ones below.
// The rule is the analysis print's: every class on the page belongs to one
// component, and every class selector in styles.mjs belongs to one of these.
// scripts/official-products/build-samples.mjs checks both directions.
// Phase 0 (样张) only; see the plan in project memory official-products-plan.
export const officialComponents = [
  { name: 'HandoutGrid', role: '讲义版：正文栏加侧栏（约 2:1），侧栏老师版印答案和讲法，学生版留白记笔记；手机上侧栏折到段后',
    classes: ['handout', 'handout--teacher', 'handout--student', 'handout--large', 'handout-meta', 'handout-row', 'handout-main'] },
  { name: 'SectionHead', role: '六段骨架的段标题：段号、段名、建议用时；不画线',
    classes: ['handout-section', 'section-open', 'section-head', 'section-no', 'section-time', 'section-lede'] },
  { name: 'TopicCard', role: '考点卡：考了几次、常见形式，数字由题库现算',
    classes: ['topic-card', 'topic-figures', 'topic-figure', 'topic-figure-value', 'topic-figure-label', 'topic-forms', 'topic-form', 'topic-form-bar', 'topic-scope'] },
  { name: 'Steps', role: '方法步骤：编号步骤，每步一句话加一个真题短例',
    classes: ['steps', 'step', 'step-no', 'step-text', 'step-example', 'step-why'] },
  { name: 'Practice', role: '练习：题目加作答空间（空的长度和行距同卷面），出处淡墨小字',
    classes: ['practice', 'practice-item', 'practice-no', 'practice-blank', 'practice-hint', 'practice-source', 'practice-lines'] },
  { name: 'Contrast', role: '易错辨析：两句一对，填好答案，下接一句区分',
    classes: ['contrast', 'contrast-pair', 'contrast-line', 'contrast-point'] },
  { name: 'SideNote', role: '侧注：老师版印答案和讲法，学生版留白',
    classes: ['side-note', 'side-note--empty', 'side-label', 'side-answer'] },
  { name: 'AnswerPage', role: '课后练与答案页：答案单独成页，老师可以不印',
    classes: ['answer-page', 'answer-list', 'answer-item'] },
  { name: 'Glossary', role: '词汇栏：词、音标、本文义，课标外的词加标记；讲义和周读共用',
    classes: ['glossary', 'glossary-item', 'glossary-word', 'glossary-ipa', 'glossary-gloss', 'glossary-off', 'glossary-legend', 'glossary--run', 'glossary--side', 'glossary-run-item'] },
  { name: 'Colophon', role: '版本行：出品名、版次、出处、勘误入口、授权声明',
    classes: ['colophon'] },
  { name: 'ReaderPage', role: '读本版：A4 双栏四页、页眉栏目名、页码；可拼 A3 对折',
    classes: ['reader', 'reader--a3', 'a3-sheet', 'reader-page', 'reader-running', 'reader-folio', 'reader-columns', 'reader-pair', 'reader-qr', 'reader-qr-box',
      'reader--v0', 'reader--a', 'reader--b', 'reader--c', 'reader-page--below', 'reader-page--news', 'reader-page--book', 'reader-page--exercise', 'reader-columns--3', 'reader-book', 'reader-book-main', 'reader-side', 'reader-after', 'reader-after--single', 'reader--leading16', 'reader--leading-16', 'reader--leading-15', 'reader--v1', 'reader--no-print-translation'] },
  { name: 'ReaderMasthead', role: '周读报头：刊名、期号、日期、难度档；不用品牌图形',
    classes: ['reader-masthead', 'reader-title', 'reader-issue', 'reader-tier', 'reader-contents'] },
  { name: 'ReaderArticle', role: '读本文章：栏目、主题语境、标题、导语、正文、词数、想一想',
    classes: ['reader-article', 'reader-article--short', 'reader-kicker', 'reader-headline', 'reader-standfirst', 'reader-body', 'reader-words', 'reader-think', 'reader-meta', 'reader-stars', 'reader-lede', 'reader-term', 'reader-translation'] },
  { name: 'ReaderChart', role: '读图：自绘折线，标题写图上有什么，注意事项印在图上',
    classes: ['reader-chart', 'chart-svg', 'chart-axis', 'chart-grid', 'chart-line', 'chart-dot', 'chart-label', 'chart-note', 'chart-caption', 'reader-chart--side'] },
  { name: 'ReaderExercise', role: '读本练习：原文挖空语法填空、词块、微写作、答案',
    classes: ['reader-exercise', 'exercise-passage', 'exercise-blank', 'chunk-list', 'chunk-item', 'writing-task', 'reader-answers'] },
  { name: 'Credits', role: '出处与授权栏：逐篇原题、作者、日期、链接、授权、改动',
    classes: ['credits', 'credit-item', 'credit-license'] },
]

export const officialComponentByClass = new Map(officialComponents.flatMap(component =>
  component.classes.map(className => [className, component.name])))
