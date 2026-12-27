// 反白：选中态的实心图（Owner 2026-12-27「只靠反白」「开始全体画反白」，BUB-727）。
// 规范和怎么加一枚：../icon-system-v2-2026-11-02/selected.md。检查：scripts/verify-eqb-icons.mjs。
// 坐标是最终的 24 网格，不再经过 G2 缩放。小卡（note-card）的实心图在 icons-v3.mjs，它是这套画法的样板。

// 实心块：路径往外长 0.625，外缘比线条版（2.25 笔）收 0.5，涂实以后看着一样大；尖角同时磨圆。
const EDGE = 0.625
const body = (d) => `<path fill="currentColor" fill-rule="evenodd" stroke-width="${EDGE * 2}" d="${d}"/>`
// 仍然是线的部分。实心图不分档，各尺寸同一粗细。
const pen = (d, width = 2.25) => `<path stroke-width="${width}" d="${d}"/>`
// 只有线、没有身体的图标：整枚换粗笔。
const BOLD = 3.1

const n = (value) => String(Number(value.toFixed(3)))
// 白缝和白点，写进 body 的同一条路径里（evenodd 挖空）。w 是看得见的宽度，画的时候补上 body 往外长的那一圈。
const hole = (cx, cy, r) => {
  const R = n(r + EDGE)
  return `M${n(cx - r - EDGE)} ${cy}a${R} ${R} 0 1 0 ${n(2 * (r + EDGE))} 0a${R} ${R} 0 1 0 ${n(-2 * (r + EDGE))} 0Z`
}
const slot = (x1, y1, x2, y2, w = 2) => {
  const r = w / 2 + EDGE
  const length = Math.hypot(x2 - x1, y2 - y1)
  const [nx, ny] = [-(y2 - y1) / length * r, (x2 - x1) / length * r]
  return `M${n(x1 + nx)} ${n(y1 + ny)}A${n(r)} ${n(r)} 0 0 1 ${n(x1 - nx)} ${n(y1 - ny)}L${n(x2 - nx)} ${n(y2 - ny)}A${n(r)} ${n(r)} 0 0 1 ${n(x2 + nx)} ${n(y2 + ny)}Z`
}
const disc = 'M2.75 12A9.25 9.25 0 1 1 21.25 12A9.25 9.25 0 1 1 2.75 12Z'
// 卷：缺一角的纸身和翘起的角，paper 和 papers 共用。
const sheet = 'M7.383 3.009H16.617Q19.776 3.009 19.776 6.168V11.775H15.9A5.525 5.525 0 0 0 10.375 17.3V20.991H7.383Q4.224 20.991 4.224 17.832V6.168Q4.224 3.009 7.383 3.009Z'
const curl = body('M15.9 15.025H19.77C19.6 18.45 17.05 20.8 13.625 20.985V17.3A2.275 2.275 0 0 1 15.9 15.025Z')

export const solidOf = (icons) => {
  const outline = (key, index = 0) => [...icons[key].line.matchAll(/ d="([^"]+)"/g)][index][1]
  return {
    // 沙发：坐垫和扶手一整块，靠背在后面，沿扶手让出一道缝。
    armchair: body('M7.6 14.2V11.6A2.4 2.4 0 0 0 2.8 11.6V15.4Q2.8 18 5.4 18H18.6Q21.2 18 21.2 15.4V11.6A2.4 2.4 0 0 0 16.4 11.6V14.2Z')
      + body('M6.4 6.26Q6.55 3.2 9.8 3.2H14.2Q17.45 3.2 17.6 6.26A5.475 5.475 0 0 0 13.345 11.125H10.655A5.475 5.475 0 0 0 6.4 6.26Z')
      + pen('M6.2 18.6V20.6M17.8 18.6V20.6'),
    // 词典：书涂实，书脊和镜子各让一道缝，镜片留空。
    'dictionary-lookup': body('M3 4.5C6.677 4.5 8.893 4.77 10.525 5.47V10.09A7.275 7.275 0 0 0 9.24 18.56C7.455 18.217 5.502 18.1 3 18.1Z')
      + body('M13.675 5.482C15.346 4.773 17.599 4.5 21 4.5V10.217A7.275 7.275 0 0 0 13.675 8.21Z')
      + '<circle cx="15.7" cy="15.2" r="3.8" stroke-width="2.3"/>' + pen('M18.6 18.1L21 20.5'),
    settings: body(outline('settings') + hole(12, 12, 3.3)),
    // 卷：和小卡同一个翘角。标题留一道白缝，第二行在 16px 会糊，不留。
    paper: body(sheet + slot(8.4, 7.6, 15.6, 7.6)) + curl,
    // 相似篇章：同卷，标题那道缝换成波纹。
    papers: body(sheet + 'M7.487 6.662C9.069 5.367 10.78 5.507 12.506 6.082C13.183 6.308 13.867 6.569 14.487 6.062A1.6 1.6 0 0 1 16.513 8.538C14.931 9.833 13.22 9.693 11.494 9.118C10.817 8.892 10.133 8.631 9.513 9.138A1.6 1.6 0 0 1 7.487 6.662Z') + curl,
    // 投屏：框涂实，两支箭头挖成白的。
    maximize: body(outline('maximize')
      + 'M13.89 5.875H16.5A1.625 1.625 0 0 1 18.125 7.5V10.11A1.625 1.625 0 0 1 15.206 11.092L14.475 11.823A1.625 1.625 0 0 1 12.177 9.525L12.908 8.794A1.625 1.625 0 0 1 13.89 5.875Z'
      + 'M10.11 18.125H7.5A1.625 1.625 0 0 1 5.875 16.5V13.89A1.625 1.625 0 0 1 8.794 12.908L9.525 12.177A1.625 1.625 0 0 1 11.823 14.475L11.092 15.206A1.625 1.625 0 0 1 10.11 18.125Z'),
    folder: body('M3.053 8.075V6.103Q3.053 4.07 5.087 4.07H8.34Q9.001 4.07 9.509 4.578L10.272 5.341Q10.729 5.798 11.492 5.798H17.388A3.558 3.558 0 0 1 20.707 8.075Z')
      + body('M3.5 11.325H20.5Q20.947 11.325 20.947 11.775V16.473A3.558 3.558 0 0 1 17.388 20.032H6.612A3.558 3.558 0 0 1 3.053 16.473V11.775Q3.053 11.325 3.5 11.325Z'),
    // 听力：头梁还是线，两只耳罩涂实。
    headphones: pen(outline('headphones')) + [1, 2].map((i) => `<path fill="currentColor" stroke-width="2.25" d="${outline('headphones', i)}"/>`).join(''),
    // 讲评：人在板前，板沿着人让开一道缝。
    presentation: body('M10.944 3.5H18.25Q20.75 3.5 20.75 6V12.5Q20.75 15 18.25 15H12.42Q11.73 12.65 10.23 11.42A5.925 5.925 0 0 0 10.944 3.5Z')
      + '<circle fill="currentColor" cx="6.2" cy="7.05" r="2.775" stroke-width="1.25"/>'
      + body('M2.85 19.9V17.35C2.85 14.6 4.05 13.35 6.2 13.35C8.35 13.35 9.55 14.6 9.55 17.35V19.9Q9.55 20.75 8.7 20.75H3.7Q2.85 20.75 2.85 19.9Z'),
    'pause-circle': body(disc + slot(9.3, 8.6, 9.3, 15.4, 2.1) + slot(14.7, 8.6, 14.7, 15.4, 2.1)),
    'info-circle': body(disc + hole(12, 7.4, 1.35) + slot(12, 12, 12, 16.3, 2.1)),
    // 定位：圆盘整块涂实会像加号或齿轮，所以圈加粗、准星涂成实点，刻度伸到圈外。
    target: '<circle cx="12" cy="12" r="7.2" stroke-width="2.6"/><circle class="dot" cx="12" cy="12" r="3.1"/>' + pen('M12 2.7V4M12 20V21.3M2.7 12H4M20 12H21.3', 2.6),
    eye: body(outline('eye') + hole(12, 11.8, 3.1)),
    star: body(outline('star')),
    pin: pen('M7 3.9C9.8 3.15 14.2 3.15 17 3.9')
      + body('M9.2 7.75C9.1 9 8.4 9.85 7.15 11.35L6.15 12.65C5.55 13.4 5.8 14.7 6.85 14.7H17.15C18.2 14.7 18.45 13.4 17.85 12.65L16.85 11.35C15.6 9.85 14.9 9 14.8 7.75Z')
      + pen('M12 15V21'),
    volume: body(outline('volume')) + pen(outline('volume', 1)),
    // 设置：杆还是线，旋钮涂实。
    sliders: pen('M2.5 7H21.5M2.5 17H21.5')
      + '<rect fill="currentColor" x="10.125" y="4.325" width="7.75" height="5.35" rx="1.375" stroke-width="1.25"/><rect fill="currentColor" x="6.125" y="14.325" width="7.75" height="5.35" rx="1.375" stroke-width="1.25"/>',
    // 下面两枚没有身体，只加粗，不垫底板。
    list: ['6.2', '12', '17.8'].map((y) => `<circle class="dot" cx="4" cy="${y}" r="1.9"/>`).join('') + pen('M9.6 6.2H20M9.6 12H20M9.6 17.8H15.4', BOLD),
    'refresh-cw': [0, 1, 2, 3].map((i) => pen(outline('refresh-cw', i), BOLD)).join(''),
  }
}
