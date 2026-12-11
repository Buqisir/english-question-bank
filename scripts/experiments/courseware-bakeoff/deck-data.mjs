// 讲评课件小试的共用数据：两条路线吃同一份数据。
// 来源：仓库测试夹具 paper-zj-2024-jan（阅读 B、语法填空），不取生产数据。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const REPO = process.env.EQB_REPO || new URL('../../../', import.meta.url).pathname;
const DIR = join(REPO, 'test-fixtures/retired-paper-assets/paper-zj-2024-jan/latest');
const read = (f) => JSON.parse(readFileSync(join(DIR, f), 'utf8'));

const asset = read('paper-asset.json');
const reading = read('analyses/reading-choice-analysis-v1.json');
const grammar = read('analyses/grammar-fill-analysis-v1.json');

const GROUP = 'group-zj-2024-jan-reading-b';
const skillLabels = { detail: '细节理解', inference: '推理判断', mainIdea: '主旨大意', wordMeaning: '词义猜测', authorPurpose: '写作目的', attitude: '态度观点', title: '标题归纳', structure: '篇章结构' };
const trapLabels = { sourceLexicalTrap: '原词照搬', polarityReversal: '黑白颠倒', scopeShift: '范围偷换', entityMismatch: '对象错配', unsupportedClaim: '无中生有' };

const group = asset.content.groups[GROUP];
const gAnalysis = reading.groups[GROUP];
const paragraphs = group.passage.paragraphs.map((p, i) => ({ id: p.paragraphId, no: i + 1, text: p.text }));

const questions = group.questionIds.map((qid) => {
  const q = asset.content.questions[qid];
  const a = reading.questions[qid];
  const answer = asset.answerKey.answers[qid].answer;
  const correct = a.optionAnalysis.find((o) => o.status === 'correct');
  const ev = correct.evidence.find((e) => e.role === 'primary') || correct.evidence[0];
  return {
    no: q.questionNo,
    stem: q.stem,
    stemZh: a.stemTranslationZh,
    skill: skillLabels[a.skill.primary] || a.skill.primary,
    focus: a.questionFocus,
    options: q.options.map((o) => ({ label: o.label, text: o.text })),
    answer,
    evidence: { paragraphNo: paragraphs.find((p) => p.id === ev.paragraphId).no, quote: ev.quote },
    traps: a.optionAnalysis.filter((o) => o.status !== 'correct').map((o) => ({
      label: o.label,
      text: q.options.find((x) => x.label === o.label).text,
      type: trapLabels[o.trap?.primaryType] || o.trap?.primaryType || '—',
      note: o.trap?.relationNote || o.trap?.explanation || '',
    })),
  };
});

// 语法填空切单句：取含该空的句子，句中别的空填上答案。
const gfText = asset.content.groups['group-zj-2024-jan-grammar-fill'].passage.paragraphs.map((p) => p.text).join(' ');
const blanks = Object.values(grammar.blanks);
const sentences = gfText.replace(/\s+/g, ' ').match(/[^.!?]+[.!?]/g).map((s) => s.trim());
function singleSentence(no) {
  const b = blanks.find((x) => x.blankNo === no);
  const s = sentences.find((x) => x.includes(`__${no}__`));
  const parts = [];
  let rest = s;
  // 拆成 [前文, 空, 后文]，别的空填答案
  rest = rest.replace(/\s*__(\d+)__\s*(\([^)]*\))?/g, (m, n, hint) => (Number(n) === no ? ` §BLANK§${hint ? ' ' + hint : ''} ` : ` ${blanks.find((x) => x.blankNo === Number(n)).answer} `)).replace(/\s+/g, ' ').trim();
  const [before, after] = rest.split('§BLANK§');
  parts.push(before.trim(), after.trim());
  return { no, before: parts[0], after: parts[1], answer: b.answer, note: b.teachingNote };
}
const grammarItems = [56, 60, 63].map(singleSentence);

// 词汇：小试手写的词义（正式版取獭獭词典），词都出自本篇。
const vocab = [
  ['audition', 'n. 试演；试镜', 'conducting auditions for my play'],
  ['landlady', 'n. 女房东', 'our landlady’s managing agent'],
  ['spare', 'adj. 备用的；多余的', 'had a spare key sent to me'],
  ['cheesy', 'adj. 俗套的；低劣的', 'cheesy love stories'],
  ['voluminous', 'adj. 大部头的；篇幅长的', 'voluminous books on various subjects'],
  ['price-point', 'n. 价位', 'This unbeatable price-point'],
];

for (const q of questions) q.note = `第 ${q.no} 题：${q.focus} 先让学生圈定位词，再点一下显示答案和依据（第 ${q.evidence.paragraphNo} 段）。`;

export const deck = {
  meta: {
    paperTitle: '2024 年 1 月浙江卷',
    section: '阅读理解 B 篇',
    topic: '电话亭变身社区图书馆',
    qRange: `第 ${questions[0].no}–${questions.at(-1).no} 题`,
    wordCount: paragraphs.map((p) => p.text.split(/\s+/).length).reduce((a, b) => a + b, 0),
    skills: Object.entries(questions.reduce((m, q) => ((m[q.skill] = (m[q.skill] || 0) + 1), m), {})).map(([k, v]) => `${k} ${v}`).join(' · '),
    qrUrl: 'https://eqbank.cc/',
  },
  overview: gAnalysis.overview,
  structure: gAnalysis.discourseStructure.paragraphs.map((p, i) => ({ no: i + 1, summary: p.summary, fn: p.function })),
  paragraphs,
  questions,
  grammarItems,
  vocab,
  notes: {
    title: '开场：交代本篇 4 道题都是细节理解，重点练定位和同义转述。',
    structure: '用段落大意表带学生回顾文章怎么走：设问开头，2006 年的经历，电话亭变图书馆，态度转变，幽默收尾。',
    passage: '带读全文。绿色底的句子是四道题的依据句，先不说哪句对哪题。',
    traps: '逐项说明错因。注意原词照搬类：选项里的词在原文出现过，意思却被换了。',
    grammar: '三句都取自本卷语法填空，限时 3 分钟，再点一下显示答案。',
    vocab: '这些词都出自本篇，先读原句再说词义。',
    qr: '布置课后：扫码回到题库看本篇讲评和相似篇章。',
  },
};
