// 路线一：把共用数据排成 @openmaic/dsl 幻灯片（1000×562.5 画布，绝对定位，文本框高度自己估）。
// 不导出动画，所以「答案先藏后显」做成两页：题目页 + 答案页。
const C = { paper: '#F6F6F4', ink: '#2C2820', muted: '#5A6C75', slate: '#29424D', line: '#E6E2D7', green: '#1FA062', greenBg: '#DDF1E7', amber: '#965A08', amberBg: '#FBEBD3', white: '#FFFFFF', head: '#ECEAE3' };
const EN = 'Times New Roman', ZH = 'Microsoft YaHei';
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function buildSlidesA(deck, qrDataUrl, opt = {}) {
  // opt.stack：答案叠在同一页上（后加的元素），导出后由 patch-pptx 加「点击出现」；opt.uSpan：下划线用 span 样式（<u> 标签会被丢掉）
  const reveals = [];
  const U = (h) => opt.uSpan ? `<span style="text-decoration: underline;">${h}</span>` : `<u>${h}</u>`;
  let n = 0;
  const id = (p) => `${p}_${++n}`;
  const theme = { backgroundColor: C.paper, themeColors: [C.slate], fontColor: C.ink, fontName: ZH };
  const slides = [];
  const notes = [];
  const push = (elements, note, reveal = null) => { reveals.push(reveal); slides.push({ id: id('s'), viewportSize: 1000, viewportRatio: 0.5625, theme, background: { type: 'solid', color: C.paper }, elements }); notes.push(note); };
  const T = (left, top, width, height, html, o = {}) => ({ id: id('t'), type: 'text', left, top, width, height, rotate: 0, content: html, defaultFontName: o.font || ZH, defaultColor: o.color || C.ink, lineHeight: o.lh || 1.35, ...(o.fill ? { fill: o.fill } : {}) });
  const R = (left, top, width, height, fill) => ({ id: id('r'), type: 'shape', left, top, width, height, rotate: 0, path: 'M 0 0 L 1 0 L 1 1 L 0 1 Z', viewBox: [1, 1], fill, fixedRatio: false });
  const p = (size, html, extra = '') => `<p style="font-size: ${size}px;${extra}">${html}</p>`;
  const en = (s) => `<span style="font-family: ${EN};">${s}</span>`;
  const head = (kicker, title) => [R(0, 0, 1000, 6, C.slate), T(50, 22, 700, 30, p(14, esc(kicker)), { color: C.muted }), T(50, 48, 900, 50, p(26, `<strong>${esc(title)}</strong>`))];
  const foot = (label) => [T(50, 524, 640, 30, p(11, esc(label)), { color: C.muted }), T(760, 524, 190, 30, p(11, '獭石 · 讲评课件小试', 'text-align: right;'), { color: C.muted })];
  const table = (left, top, width, cols, rows, o = {}) => ({
    id: id('tb'), type: 'table', left, top, width, height: rows.length * (o.rowH || 44), rotate: 0, outline: { width: 1, style: 'solid', color: C.line }, colWidths: cols, cellMinHeight: o.rowH || 40,
    data: rows.map((r, ri) => r.map((text, ci) => ({ id: id('c'), colspan: 1, rowspan: 1, text, style: { fontsize: (o.size || 15) + 'px', fontname: o.enCols?.includes(ci) && ri > 0 ? EN : ZH, color: C.ink, bold: ri === 0, backcolor: ri === 0 ? C.head : C.white } }))),
  });
  const m = deck.meta;

  // 1 标题页
  push([R(0, 0, 1000, 6, C.slate), T(70, 140, 860, 36, p(16, esc(`${m.paperTitle} · 试卷讲评`)), { color: C.muted }), T(70, 178, 860, 80, p(40, `<strong>${esc(m.section)}：${esc(m.topic)}</strong>`)), T(70, 268, 860, 36, p(17, esc(`${m.qRange} · ${m.wordCount} 词 · ${m.skills}`)), { color: C.muted }), R(70, 322, 80, 3, C.slate), T(70, 340, 860, 90, p(15, esc(deck.overview)), { color: C.ink, lh: 1.6 }), ...foot('数据来自仓库测试夹具 paper-zj-2024-jan')], deck.notes.title);

  // 2 语篇结构
  push([...head('语篇概览', '先看文章怎么走'), table(50, 112, 900, [0.1, 0.55, 0.35], [['段落', '大意', '作用'], ...deck.structure.map((s) => [`第 ${s.no} 段`, s.summary, s.fn])], { rowH: 62, size: 12 }), ...foot('段落大意和作用来自导题时的讲评数据')], deck.notes.structure);

  // 3 原文（依据句高亮）
  const quotes = deck.questions.map((q) => q.evidence.quote);
  const hl = (t) => quotes.reduce((s, qt) => (s.includes(esc(qt)) ? s.replace(esc(qt), `<span style="background-color: ${C.greenBg};">${esc(qt)}</span>`) : s), esc(t));
  push([...head('原文', '带读全文'), T(50, 104, 900, 410, deck.paragraphs.map((pp) => p(13.5, en(`<span style="color: ${C.muted};">${pp.no}</span>&nbsp;&nbsp;${hl(pp.text)}`), ' margin-bottom: 4px;')).join(''), { lh: 1.42 }), ...foot('绿色底：四道题的依据句')], deck.notes.passage);

  // 4–11 每题两页：题目页、答案页
  for (const q of deck.questions) {
    const para = deck.paragraphs.find((x) => x.no === q.evidence.paragraphNo);
    const paraHL = esc(para.text).replace(esc(q.evidence.quote), `<span style="background-color: ${C.greenBg};">${U(esc(q.evidence.quote))}</span>`);
    const stem = p(19, `<strong>${q.no}.</strong> ${en(esc(q.stem))}`);
    const opts = (show) => q.options.map((o) => {
      const ok = o.label === q.answer;
      const txt = en(`${o.label}. ${esc(o.text)}`);
      return p(17, show && ok ? `<strong>${txt}</strong>` : txt, show ? (ok ? ` color: ${C.green};` : ` color: ${C.muted};`) : '');
    }).join('');
    const left = (body) => T(50, 104, 430, 380, p(12, `第 ${para.no} 段`, ` color: ${C.muted};`) + p(15, en(body)), { lh: 1.5 });
    if (opt.stack) {
      const ov = [{ ...left(paraHL), fill: C.paper }, T(520, 200, 430, 150, opts(true), { lh: 1.6, fill: C.paper }), T(520, 360, 430, 120, p(14, `<strong>答案 ${q.answer}</strong>　${esc(q.focus)}`), { fill: C.white, lh: 1.5 })];
      push([...head(`第 ${q.no} 题 · ${q.skill}`, '先读题干，圈定位词；点一下显示答案'), left(esc(para.text)), R(500, 112, 1, 370, C.line), T(520, 104, 430, 90, stem, { lh: 1.4 }), T(520, 200, 430, 150, opts(false), { lh: 1.6 }), T(520, 360, 430, 60, p(14, esc(q.stemZh)), { color: C.muted }), ...foot('答案和依据句在点击后出现'), ...ov], q.note, [ov.length]);
      continue;
    }
    push([...head(`第 ${q.no} 题 · ${q.skill}`, '先读题干，圈定位词'), left(esc(para.text)), R(500, 112, 1, 370, C.line), T(520, 104, 430, 90, stem, { lh: 1.4 }), T(520, 200, 430, 150, opts(false), { lh: 1.6 }), T(520, 360, 430, 60, p(14, esc(q.stemZh)), { color: C.muted }), ...foot('答案未显示 · 下一页显示答案和依据')], q.note);
    push([...head(`第 ${q.no} 题 · ${q.skill}`, `答案 ${q.answer}：回到第 ${para.no} 段`), left(paraHL), R(500, 112, 1, 370, C.line), T(520, 104, 430, 90, stem, { lh: 1.4 }), T(520, 200, 430, 150, opts(true), { lh: 1.6 }), T(520, 360, 430, 120, p(14, `<strong>考查</strong>　${esc(q.focus)}`), { fill: C.white, lh: 1.5 }), ...foot('答案页 · 依据句加下划线')], `显示答案 ${q.answer}。依据在第 ${para.no} 段：${q.evidence.quote}`);
  }

  // 干扰项（第 27 题）
  const q27 = deck.questions.at(-1);
  push([...head(`第 ${q27.no} 题 · 干扰项`, '错在哪一类'), table(50, 112, 900, [0.28, 0.14, 0.58], [['选项', '错因', '说明'], ...q27.traps.map((t) => [`${t.label}. ${t.text}`, t.type, t.note])], { rowH: 96, size: 12, enCols: [0] }), ...foot('错因分类来自导题时的讲评数据')], deck.notes.traps);

  // 语法单句：题目页、答案页（空位用下划线字符，<u> 加空格的空位导出后不显示）
  const gLine = (g, i, show) => p(18, `${i + 1}. ${en(`${esc(g.before)} ${show ? `<span style="color: ${C.green};"><strong>${U(esc(g.answer))}</strong></span>` : (opt.uSpan ? U('&nbsp;'.repeat(16)) : '__________')} ${esc(g.after)}`)}`, ' margin-bottom: 10px;');
  if (opt.stack) {
    // 每句一个文本框：题目框在前，答案框（同位置、纸色底）在后，逐句点击出现
    const rows = deck.grammarItems.map((g, i) => [T(50, 110 + i * 130, 900, 120, gLine(g, i, false), { lh: 1.6 }), T(50, 110 + i * 130, 900, 120, gLine(g, i, true) + p(13, esc(g.note), ` color: ${C.muted};`), { lh: 1.5, fill: C.paper })]);
    push([...head('当堂练 · 语法填空单句', '同卷语法填空切出的三句；点一下逐句显示答案'), ...rows.map((r) => r[0]), ...foot('空位是带下划线的空格，可以直接改'), ...rows.map((r) => r[1])], deck.notes.grammar, rows.map(() => 1));
  } else {
  push([...head('当堂练 · 语法填空单句', '同卷语法填空切出的三句'), T(50, 110, 900, 380, deck.grammarItems.map((g, i) => gLine(g, i, false)).join(''), { lh: 1.7 }), ...foot('限时 3 分钟 · 下一页显示答案')], deck.notes.grammar);
  push([...head('当堂练 · 答案', '同卷语法填空切出的三句'), T(50, 110, 900, 400, deck.grammarItems.map((g, i) => gLine(g, i, true) + p(13, esc(g.note), ` color: ${C.muted}; margin-bottom: 8px;`)).join(''), { lh: 1.55 }), ...foot('讲解来自导题时的语法填空讲评数据')], '逐句核对，说明每个形式的理由。');
  }

  // 词汇
  push([...head('词汇', '本篇里的生词'), table(50, 112, 900, [0.2, 0.3, 0.5], [['词', '本文义', '原文'], ...deck.vocab], { rowH: 52, size: 15, enCols: [0, 2] }), ...foot('词义为小试手写，正式版取獭獭词典')], deck.notes.vocab);

  // 二维码
  push([...head('课后', '扫码回到题库'), { id: id('img'), type: 'image', left: 70, top: 140, width: 220, height: 220, rotate: 0, fixedRatio: true, src: qrDataUrl }, T(330, 140, 620, 240, p(21, '<strong>本篇讲评和相似篇章</strong>') + p(17, '学生扫码可以看到本篇的讲评、词汇和话题相近的真题阅读。') + p(17, '老师可以把这 4 题加进草稿卷，连同当堂练一起打印。'), { lh: 1.7 }), ...foot('二维码指向题库')], deck.notes.qr);

  return { slides, notes, reveals };
}
