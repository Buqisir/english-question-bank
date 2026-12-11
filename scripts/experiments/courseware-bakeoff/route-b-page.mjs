// 路线二：把共用数据排成网页（1280×720 的 .slide），再用 dom-to-pptx 在浏览器里导出。
// 「答案先藏后显」用 dom-to-pptx 的点击出现动画：fade-in animate-trigger-on-click。
import { exportToPptx } from 'dom-to-pptx';
import QRCode from 'qrcode';
import deck from './out/deck.json';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const CLICK = 'fade-in animate-trigger-on-click';

export const CSS = `
.deck-root{position:absolute;left:0;top:0;width:1280px}
.slide{width:1280px;height:720px;background:#F6F6F4;color:#2C2820;font-family:"Microsoft YaHei","Noto Sans CJK SC",sans-serif;box-sizing:border-box;padding:30px 64px 0;position:relative;margin-bottom:20px;overflow:hidden}
.topbar{position:absolute;left:0;top:0;width:1280px;height:8px;background:#29424D}
.kicker{font-size:18px;color:#5A6C75}.title{font-size:33px;font-weight:700;margin:4px 0 22px}
.cols{display:flex;gap:34px}.col{flex:1}.vline{width:1px;background:#E6E2D7;align-self:stretch}
.en{font-family:"Times New Roman","Liberation Serif",serif}
.para{font-size:21px;line-height:1.5;margin:0}.passage p{font-size:18px;line-height:1.42;margin:0 0 6px}
.pno{color:#5A6C75;margin-right:8px}
.stem{font-size:26px;line-height:1.35;margin-bottom:14px}.opt{font-size:23px;line-height:1.75}
.zh{font-size:17px;color:#5A6C75;margin-top:10px}
.hl{background:#DDF1E7}
.reveal{background:#fff;padding:12px 16px;font-size:19px;line-height:1.5;margin-top:14px;border:1px solid #1FA062}
.ans{color:#1FA062;font-weight:700}
.blank{display:inline-block;min-width:130px;border-bottom:2px solid #2C2820;height:1.05em;vertical-align:baseline;margin:0 4px}
.gline{font-size:26px;line-height:1.7;margin:0 0 6px}.gans{font-size:20px;color:#1FA062;margin:0 0 16px 28px}
.foot{position:absolute;left:64px;right:64px;bottom:16px;font-size:14px;color:#5A6C75;display:flex;justify-content:space-between}
table{border-collapse:collapse;width:100%;font-size:19px}td,th{border:1px solid #E6E2D7;padding:9px 12px;text-align:left;vertical-align:top;background:#fff;line-height:1.4}th{background:#ECEAE3}
.big{font-size:52px;font-weight:700;margin:8px 0 16px}.sub{font-size:21px;color:#5A6C75}.rule{width:100px;height:4px;background:#29424D;margin:26px 0}
.qr{display:flex;gap:40px;align-items:flex-start;margin-top:20px}.qr img{width:280px;height:280px}
.qr h3{font-size:28px;margin:0 0 14px}.qr p{font-size:22px;line-height:1.7;margin:0}
`;

const foot = (l) => `<div class="foot"><span>${esc(l)}</span><span>獭石 · 讲评课件小试</span></div>`;
const head = (k, t) => `<div class="kicker">${esc(k)}</div><div class="title">${esc(t)}</div>`;

export async function renderDeck(root) {
  const m = deck.meta;
  const qr = await QRCode.toDataURL(m.qrUrl, { margin: 1, width: 400 });
  const quotes = deck.questions.map((q) => q.evidence.quote);
  const hlAll = (t) => quotes.reduce((s, qt) => (s.includes(esc(qt)) ? s.replace(esc(qt), `<span class="hl">${esc(qt)}</span>`) : s), esc(t));
  const s = [];
  const slide = (note, body) => s.push(`<div class="slide"><template data-pptx-notes>${esc(note)}</template><div class="topbar"></div>${body}</div>`);

  slide(deck.notes.title, `<div style="height:110px"></div><div class="sub">${esc(m.paperTitle)} · 试卷讲评</div><div class="big">${esc(m.section)}：${esc(m.topic)}</div><div class="sub">${esc(`${m.qRange} · ${m.wordCount} 词 · ${m.skills}`)}</div><div class="rule"></div><div style="font-size:19px;line-height:1.6">${esc(deck.overview)}</div>${foot('数据来自仓库测试夹具 paper-zj-2024-jan')}`);
  slide(deck.notes.structure, `${head('语篇概览', '先看文章怎么走')}<table style="font-size:17px"><tr><th style="width:9%">段落</th><th>大意</th><th style="width:34%">作用</th></tr>${deck.structure.map((x) => `<tr><td>第 ${x.no} 段</td><td>${esc(x.summary)}</td><td>${esc(x.fn)}</td></tr>`).join('')}</table>${foot('段落大意和作用来自导题时的讲评数据')}`);
  slide(deck.notes.passage, `${head('原文', '带读全文')}<div class="passage en">${deck.paragraphs.map((p) => `<p><span class="pno">${p.no}&nbsp;&nbsp;</span>${hlAll(p.text)}</p>`).join('')}</div>${foot('绿色底：四道题的依据句')}`);

  for (const q of deck.questions) {
    const para = deck.paragraphs.find((x) => x.no === q.evidence.paragraphNo);
    slide(q.note, `${head(`第 ${q.no} 题 · ${q.skill}`, '先读题干，圈定位词；点一下显示答案')}
      <div class="cols"><div class="col"><div class="kicker">第 ${para.no} 段</div><p class="para en">${esc(para.text).replace(esc(q.evidence.quote), `<span class="hl ${CLICK}">${esc(q.evidence.quote)}</span>`)}</p></div><div class="vline"></div>
      <div class="col"><div class="stem"><b>${q.no}.</b> <span class="en">${esc(q.stem)}</span></div>
      ${q.options.map((o) => `<div class="opt en">${o.label}. ${esc(o.text)}</div>`).join('')}
      <div class="zh">${esc(q.stemZh)}</div>
      <div class="reveal ${CLICK}"><span class="ans">答案 ${q.answer}</span>　${esc(q.focus)}</div></div></div>${foot('答案和依据句在点击后出现')}`);
  }

  const q27 = deck.questions.at(-1);
  slide(deck.notes.traps, `${head(`第 ${q27.no} 题 · 干扰项`, '错在哪一类')}<table style="font-size:17px"><tr><th style="width:26%">选项</th><th style="width:12%">错因</th><th>说明</th></tr>${q27.traps.map((t) => `<tr><td class="en">${t.label}. ${esc(t.text)}</td><td>${esc(t.type)}</td><td>${esc(t.note)}</td></tr>`).join('')}</table>${foot('错因分类来自导题时的讲评数据')}`);

  slide(deck.notes.grammar, `${head('当堂练 · 语法填空单句', '同卷语法填空切出的三句；点一下逐句显示答案')}${deck.grammarItems.map((g, i) => `<p class="gline en">${i + 1}. ${esc(g.before)} __________ ${esc(g.after)}</p><p class="gans ${CLICK}"><b class="en">${esc(g.answer)}</b>　${esc(g.note)}</p>`).join('')}${foot('空位用下划线字符；纯空格的下划线导出后会被丢掉')}`);
  slide(deck.notes.vocab, `${head('词汇', '本篇里的生词')}<table><tr><th style="width:20%">词</th><th style="width:30%">本文义</th><th>原文</th></tr>${deck.vocab.map((v) => `<tr><td class="en">${esc(v[0])}</td><td>${esc(v[1])}</td><td class="en">${esc(v[2])}</td></tr>`).join('')}</table>${foot('词义为小试手写，正式版取獭獭词典')}`);
  slide(deck.notes.qr, `${head('课后', '扫码回到题库')}<div class="qr"><img src="${qr}" alt=""><div><h3>本篇讲评和相似篇章</h3><p>学生扫码可以看到本篇的讲评、词汇和话题相近的真题阅读。</p><p>老师可以把这 4 题加进草稿卷，连同当堂练一起打印。</p></div></div>${foot('二维码指向题库')}`);

  root.innerHTML = s.join('');
  return [...root.querySelectorAll('.slide')];
}

export async function exportB(root) {
  const t0 = performance.now();
  const slides = await renderDeck(root);
  const blob = await exportToPptx(slides, { skipDownload: true, autoEmbedFonts: false });
  return { blob, ms: Math.round(performance.now() - t0), slides: slides.length };
}

if (typeof window !== 'undefined') {
  window.__routeB = { exportB, CSS };
}
