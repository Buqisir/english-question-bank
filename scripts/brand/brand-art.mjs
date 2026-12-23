#!/usr/bin/env node
// 手册和宣传用的獭獭图（BRAND.md §4.4、§4.5、§5.2，第 136 条，BUB-583）：身体和网站场景图是同一批，
// 换手里的东西、身上戴的和周围的水。道具用石色，不用整块的墨（第 133 条起界面里的道具也是这样）。
// 输出到 design/brand-2026-10-13/mascot/{props,upright,calendar,kelp}/、illustration/ 和 illustration/promo/。
// 用法：node scripts/brand/brand-art.mjs
import fs from 'node:fs'
import path from 'node:path'
import { ROOT, C, body, pts, front, at, water, above, stone, fan, ribs, resetIds } from './otter-parts.mjs'

const BRAND = path.join(ROOT, 'design/brand-2026-10-13')
const TURN = name => path.join(BRAND, `mascot/turnaround/${name}.svg`)
const KELP = '#2C6E56'
const still = s => s.replace(/ class="[^"]*"/g, '')
const doc = (box, label, inner) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}"><title>${label}</title>${still(inner)}</svg>\n`
const save = (file, box, label, make) => { resetIds(); const out = path.join(BRAND, file); fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, doc(box, label, make())) }
const put = (x, y, r, k, inner) => `<g transform="translate(${x} ${y}) rotate(${r}) scale(${k})">${inner}</g>`
const line = (d, w, c) => `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`

// ---- 学科道具：两爪之间，中心在 (0,0)，大约 ±105 ----
const PROP = {
  'en-card': ['英语 · 字母卡', 398, 262, -10, `<rect x="-88" y="-104" width="176" height="208" rx="24" fill="${C.slate}"/><rect x="-74" y="-90" width="148" height="180" rx="14" fill="#fff"/>${line('M-38 50L0-52 38 50M-23 16H23', 21, C.deep)}`],
  'math-set-square': ['数学 · 三角尺', 408, 272, -4, `<path fill-rule="evenodd" d="M-104 92V-96C-104-112-88-118-77-107L112 82C122 92 116 104 102 104H-92C-100 104-104 100-104 92ZM-64 64H42L-64-42Z" fill="${C.slate}"/>`],
  'zh-brush': ['语文 · 毛笔', 398, 282, 64, `<rect x="-12" y="-128" width="24" height="232" rx="12" fill="${C.slate}"/><rect x="-17" y="-140" width="34" height="34" rx="6" fill="${C.stone}"/><path d="M-17-136C-30-164-16-190 0-226C16-190 30-164 17-136Z" fill="${C.ink}"/>`],
  'geo-globe': ['地理 · 地球仪', 402, 250, 14, `<path d="M-34 126H34M0 98V126" stroke="${C.deep}" stroke-width="18" stroke-linecap="round"/><path d="M10-116A108 108 0 1 1-54 94" fill="none" stroke="${C.deep}" stroke-width="13" stroke-linecap="round"/><circle r="88" fill="${C.stone}"/><path d="M-66-40C-52-66-22-78 0-74C10-60-8-52-12-36C-18-18-38-22-42-4C-50 0-68-14-66-40ZM-30 16C-8 8 14 20 14 38C10 58-6 72-16 74C-30 60-38 34-30 16ZM34-44C52-54 66-46 74-32C82-10 76 14 66 28C50 26 48 8 36 0C24-10 22-34 34-44Z" fill="${C.mist}"/>`],
  'phy-magnet': ['物理 · U 形磁铁', 408, 270, 8, `<path d="M-68-92V6A68 68 0 0 0 68 6V-92" fill="none" stroke="${C.slate}" stroke-width="54"/><path d="M-68-104V-58M68-104V-58" fill="none" stroke="#fff" stroke-width="54"/><path d="M-95-104H-41V-58H-95ZM41-104H95V-58H41Z" fill="none" stroke="${C.slate}" stroke-width="9" stroke-linejoin="round"/>`],
  'chem-flask': ['化学 · 烧瓶', 400, 250, 9, `<path d="M-28-112V-38L-92 74C-104 96-92 112-70 112H70C92 112 104 96 92 74L28-38V-112Z" fill="#fff" stroke="${C.slate}" stroke-width="15" stroke-linejoin="round"/><path d="M-54 24H54L82 76C88 90 82 100 68 100H-68C-82 100-88 90-82 76Z" fill="${C.stone}"/><circle cx="-18" cy="62" r="11" fill="${C.mist}"/><circle cx="22" cy="78" r="7" fill="${C.mist}"/>${line('M-40-114H40', 20, C.slate)}`],
  'bio-leaf': ['生物 · 叶子', 404, 262, 28, `<path d="M0 126C-6 90-4 70 0 46" fill="none" stroke="${KELP}" stroke-width="15" stroke-linecap="round"/><path d="M0-128C62-92 92-34 74 24C62 60 30 78 0 82C-30 78-62 60-74 24C-92-34-62-92 0-128Z" fill="${KELP}"/>${line('M0-82V66M0-22L38-52M0 22L44-10M0-22L-38-52M0 22L-44-10', 8, C.pale)}`],
  'his-scroll': ['历史 · 卷轴', 400, 262, -7, `<rect x="-88" y="-76" width="176" height="152" fill="#fff"/>${line('M-48-36H48M-48 0H48M-48 36H14', 12, C.line)}<rect x="-112" y="-100" width="34" height="200" rx="17" fill="${C.slate}"/><rect x="78" y="-100" width="34" height="200" rx="17" fill="${C.slate}"/><path d="M-95-112V-104M-95 104V112M95-112V-104M95 104V112" stroke="${C.deep}" stroke-width="16" stroke-linecap="round"/>`],
}
const nearPaw = b => front(b, 'n', [[262, 236], [352, 236], [352, 356], [262, 356]])
const farPaw = b => front(b, 'f', [[461, 222], [545, 222], [545, 334], [468, 334]])
const afloat = inner => `${above(330, at(84, 54, .5, inner))}${water(78, 554, 322, 24)}`
for (const [id, [label, x, y, r, art]] of Object.entries(PROP)) save(`mascot/props/prop-${id}.svg`, '74 62 484 288', label, () => { const b = body('read'); return afloat(b.s + put(x, y, r, 1, art) + nearPaw(b) + farPaw(b)) })

// ---- 穿戴：帽子以帽檐底边中点为原点，围巾分脖子一圈和垂下来的一截 ----
const cap = `<path d="M-70-12V24C-40 46 40 46 70 24V-12Z" fill="${C.deep}"/><path d="M0-74L150-26 0 24-150-26Z" fill="${C.slate}"/><path d="M0-26L146-25V26" fill="none" stroke="${C.stone}" stroke-width="8" stroke-linejoin="round"/><path d="M134 22H158L163 62H129Z" fill="${C.stone}"/>`
const lying = b => `<g transform="translate(372 279)">${stone}</g>` + front(b, 'n', [[284, 250], [376, 250], [376, 318], [340, 340], [284, 346]])
const scarfFloat = `<path d="M44 246C40 236 52 230 62 234C110 256 190 268 244 244C258 240 268 252 262 268C258 284 250 290 238 294C180 316 100 308 54 286C44 280 46 262 44 246Z" fill="${C.slate}"/><path d="M96 296L164 306 150 420 78 402Z" fill="${C.slate}"/>${line('M88 364L148 378M84 386L146 400', 9, C.mist)}<path d="M88 280C104 268 160 274 172 290C176 312 160 326 132 324C104 322 84 306 88 280Z" fill="${C.deep}"/>`
save('mascot/props/wear-scarf.svg', '74 62 484 288', '冬天 · 围巾', () => { const b = body('float'); return afloat(b.s + lying(b) + scarfFloat) })
save('mascot/props/wear-cap.svg', '74 42 484 308', '毕业季 · 毕业帽', () => { const b = body('float'); return afloat(b.s + lying(b) + put(152, 54, -16, 1, `<g transform="scale(-.9 .9)">${cap}</g>`)) })

// ---- 直立：正面站着的一只，两只前臂盖在东西上面 ----
const arms = b => front(b, 'l', [[170, 560], [262, 560], [300, 652], [346, 706], [392, 754], [421, 796], [421, 900], [360, 900], [170, 740]]) + front(b, 'r', [[672, 560], [580, 560], [542, 652], [496, 706], [450, 754], [421, 796], [421, 900], [482, 900], [672, 740]])
// 两只爪尖：东西在前臂前面、只由爪尖扶着的时候用
const tips = b => `<clipPath id="${b.k}t"><ellipse cx="374" cy="822" rx="58" ry="84" transform="rotate(-34 374 822)"/><ellipse cx="468" cy="822" rx="58" ry="84" transform="rotate(34 468 822)"/></clipPath><g clip-path="url(#${b.k}t)">${b.over}</g>`
const stand = (file, label, make) => save(file, '10 20 726 1468', label, () => { const b = body(TURN('front')); return make(b) })
const closedBook = `<rect x="-150" y="-190" width="300" height="380" rx="20" fill="${C.deep}"/><path d="M-128-172H138V166H-128Z" fill="#fff"/><rect x="-150" y="-190" width="276" height="366" rx="18" fill="${C.slate}"/><rect x="-104" y="-138" width="184" height="66" rx="12" fill="${C.mist}"/>${line('M-76-105H48', 13, C.line)}<path d="M-124-190V176" stroke="${C.deep}" stroke-width="8"/>`
stand('mascot/upright/upright-01-hug-book.svg', '抱着书', b => b.s + put(424, 640, -5, .86, closedBook) + arms(b))
const gift = `<path d="M-168 20C-168-52-92-98 4-98S168-52 168 14 98 98 0 98-168 90-168 20Z" fill="${C.slate}"/><path d="M-116-22C-86-62-38-76 12-76S112-60 134-22C82 0 40 6-8 6S-86-4-116-22Z" fill="${C.stone}"/><path d="M0-98V98M-166 26C-80 44 80 44 166 22" stroke="${C.mist}" stroke-width="17" fill="none"/><path d="M0-96C-30-146-84-146-84-114-84-92-34-90 0-96ZM0-96C30-146 84-146 84-114 84-92 34-90 0-96Z" fill="${C.mist}" stroke="${C.stone}" stroke-width="7"/>`
stand('mascot/upright/upright-08-gift-stone.svg', '捧着系丝带的石头', b => b.s + put(421, 672, 0, .7, gift) + arms(b))
const diploma = `<rect x="-216" y="-40" width="432" height="80" rx="16" fill="#fff"/><rect x="-216" y="-40" width="432" height="80" rx="16" fill="none" stroke="${C.stone}" stroke-width="10"/><ellipse cx="206" cy="0" rx="22" ry="40" fill="${C.line}" stroke="${C.stone}" stroke-width="10"/><path d="M-24-44H24V44H-24Z" fill="${C.slate}"/><path d="M0 0C-26-40-74-36-70-8-66 14-26 12 0 0ZM0 0C26-40 74-36 70-8 66 14 26 12 0 0Z" fill="${C.slate}"/>`
save('mascot/upright/upright-07-graduate.svg', '10 -68 726 1556', '毕业', () => { const b = body(TURN('front')); return b.s + put(430, 640, -58, .84, diploma) + arms(b) + put(421, 38, 0, 1.3, cap) })
const openCover = `<path d="M0 34C-60-6-150-14-224 4V206C-150 190-60 200 0 236C60 200 150 190 224 206V4C150-14 60-6 0 34Z" fill="${C.deep}"/><path d="M0 14C-56-22-140-30-206-14V184C-140 168-56 178 0 214C56 178 140 168 206 184V-14C140-30 56-22 0 14Z" fill="#fff"/><path d="M0 52C-60 14-150 8-224 24V206C-150 190-60 200 0 236C60 200 150 190 224 206V24C150 8 60 14 0 52Z" fill="${C.slate}"/><path d="M0 52V236" stroke="${C.deep}" stroke-width="8"/>`
stand('mascot/upright/upright-06-sit-read.svg', '坐着看书', b => b.s + put(421, 616, 0, 1, openCover) + tips(b))
save('mascot/upright/upright-02-backpack.svg', '10 20 726 1468', '背着小书包', () => { const b = body(TURN('quarter'))
  const bag = `<path d="M262 452C150 440 74 520 74 660V850C74 900 106 924 156 924H300V452Z" fill="${C.slate}"/><path d="M80 740H262V900H150C104 900 80 884 80 846Z" fill="${C.deep}"/>${line('M118 776H214', 13, C.stone)}`
  const strap = `<path d="M300 380C352 424 372 520 356 640L316 640C326 534 306 456 262 420Z" fill="${C.slate}"/>`
  return bag + b.s + strap })
save('mascot/upright/upright-03-wave.svg', '30 20 700 946', '打招呼', () => body('card').s)
const shell = `<path d="${fan(150)}" fill="${C.slate}"/><path d="${ribs(36, 130, .09, .105)}" fill="${C.stone}"/><path d="M-36-12C-24-17 24-17 36-12L28 10C16 14-16 14-28 10Z" fill="${C.deep}"/>`
save('mascot/upright/upright-04-shell.svg', '30 20 714 946', '端详一枚扇贝', () => { const b = body('card'); return b.s + put(622, 272, 20, .7, shell) + front(b, 'p', [[540, 300], [566, 258], [612, 236], [660, 260], [600, 400], [520, 420]]) })
const pool = `<path d="M-40 912C-40 886 0 878 40 882Q90 872 140 882T240 882T340 882T440 882T540 882T640 882L690 882C740 880 770 892 770 910C770 934 730 942 680 942H50C0 942-40 936-40 912Z" fill="${C.pale}"/>${line('M40 914q22-8 44 0t44 0M500 918q22-8 44 0t44 0', 7, C.mint)}`
const givePaws = `<g transform="translate(0 0)">${fs.readFileSync(path.join(BRAND, 'mascot/scenes/body-give-paws.svg'), 'utf8').replace(/<\/?svg[^>]*>/g, '')}</g>`
const bust = (file, label, over, top = 0) => save(file, `-46 ${top + 6} 822 ${942 - top}`, label, () => { const b = body('give'); return b.s + over + pool })
bust('mascot/upright/upright-05-wade-read.svg', '立在水里看书', put(355, 560, 0, 1.06, openCover) + givePaws)
bust('mascot/calendar/peek-login-gift.svg', '递一块系丝带的石头', put(355, 744, 0, 1.12, gift) + givePaws)
bust('mascot/calendar/peek-login-cap.svg', '戴毕业帽', put(355, 40, 0, 1.36, cap), -74)
const scarfFront = `<path d="M148 346C240 398 470 398 562 346C574 342 582 350 584 362L588 400C588 414 584 420 574 426C480 474 230 474 136 426C126 420 122 414 122 400L126 362C128 350 136 342 148 346Z" fill="${C.slate}"/><path d="M196 436L290 448 280 640 176 624Z" fill="${C.slate}"/>${line('M190 560L276 572M186 592L274 604', 12, C.mist)}<path d="M180 404C204 384 290 392 306 416C312 448 288 470 246 468C204 466 174 444 180 404Z" fill="${C.deep}"/>`
bust('mascot/calendar/peek-login-scarf.svg', '围着围巾', scarfFront)
bust('mascot/calendar/peek-login.svg', '从水里探出来', '')

// ---- 巨藻里的两张：裹着巨藻漂着、往下潜 ----
const blade = (x, y, r, k, c = KELP) => put(x, y, r, k, `<path d="M0 0C-22-26-26-66 0-104C26-66 22-26 0 0Z" fill="${c}"/>`)
const wrap = b => { const band = d => line(d, 30, KELP)
  return `<g clip-path="url(#${b.k})">${band('M392 300C452 372 474 480 440 620')}${band('M566 280C628 352 636 470 580 620')}</g>${blade(470, 470, 74, .78)}${blade(424, 372, -62, .62)}${blade(622, 420, 70, .8)}${blade(604, 350, -58, .66)}${blade(462, 540, -76, .6)}` }
const wrapped = () => { const b = body('float'); return b.s + wrap(b) + lying(b) }
save('mascot/kelp/otter-kelp-wrap.svg', '74 62 484 288', '裹着巨藻漂着', () => afloat(wrapped()))
save('mascot/kelp/otter-dive.svg', '0 0 1048 736', '往下潜', () => body('dive').s)

// ---- 三张中图：巨藻和水沿用 2026-11-16 的画法，只把獭獭换成新身体 ----
const surface = (y, inner) => { const id = 'line' + Math.round(y); return `<clipPath id="${id}"><rect x="-200" y="-400" width="2000" height="${y + 400}"/></clipPath><g clip-path="url(#${id})">${inner}</g>` }
const ripple = (x0, x1, y, w) => { const m = (x0 + x1) / 2; return line(`M${x0 - 10} ${y}q${(m - x0) / 2} ${w * 2.6} ${(m - x0) * .8} ${w * 2.6}M${x1 - (x1 - m) * .5} ${y + w * 3}q${(x1 - m) * .25} 0 ${(x1 - m) * .5} ${-w * 2.4}`, w, C.mint) }
const holding = () => { const b = body('float'); return b.s + lying(b) }
const swap = (from, to, note, cut, art, box) => { resetIds(); const src = fs.readFileSync(path.join(BRAND, from), 'utf8'), i = src.lastIndexOf(cut); if (i < 0) throw new Error(from)
  fs.writeFileSync(path.join(BRAND, to), src.slice(0, i).replace(/<!--[\s\S]*?-->/, `<!-- ${note} 由 scripts/brand/brand-art.mjs 生成。 -->`).replace(/viewBox="[^"]+"/, m => box ? `viewBox="${box}"` : m) + still(`<g id="otter">${art()}</g>`) + '\n</svg>\n') }
const MID = 'illustration/kelp-'
swap(MID + 'forest-2026-11-16.svg', MID + 'forest-2026-12-23.svg', '巨藻林中图（2026-12-23，第 136 条）：獭獭换成新身体，巨藻和水面照 2026-11-16 那张。', '<svg x=', () => surface(120.6, at(110, -10, .235, holding())), '0 -30 480 330')
swap(MID + 'dive-2026-11-16.svg', MID + 'dive-2026-12-23.svg', '潜水中图（2026-12-23，第 136 条）：獭獭换成新身体，巨藻和水面照 2026-11-16 那张。', '<svg x=', () => at(204, 58, .252, body('dive').s), '0 -30 480 330')
swap(MID + 'canopy-2026-11-16.svg', MID + 'canopy-2026-12-23.svg', '林冠透光中图（2026-12-23，第 136 条）：獭獭换成新身体，水、光和巨藻照 2026-11-16 那张。', '<svg x=', () => surface(96, at(92, -33, .234, holding())) + ripple(98, 316, 98, 2.4), '0 -40 480 340')

// ---- 平面宣传大图：同一张画，獭獭裹着巨藻漂在水面上（排版在 promo.html） ----
const PROMO = 'illustration/promo/promo-'
const promoNote = '宣传大图的画（第 63 条的构图，2026-12-23 按第 136 条换成新身体）。字在 promo.html。'
swap(PROMO + 'wide-art.svg', PROMO + 'wide-art.svg', promoNote, '<g id="otter"', () => surface(330, at(782, 118, .384, wrapped())) + ripple(800, 1160, 334, 5))
swap(PROMO + 'tall-art.svg', PROMO + 'tall-art.svg', promoNote, '<g id="otter"', () => surface(860, at(466, 556, .55, wrapped())) + ripple(490, 1010, 866, 7))
console.log('ok')
