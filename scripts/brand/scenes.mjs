#!/usr/bin/env node
// 空白页、等待和开站用的场景图（BRAND.md §4.7、第 133 条，BUB-583）：身体 + 手写道具 + 水面或石头，合成带动画的 SVG。
//
// 身体在 design/brand-2026-10-13/mascot/scenes/body-*.svg（按「甲」的草图描成少段曲线），道具、水面、石头写在本文件里。
// 输出到 app/public/brand/scenes/，画布 640×400：
//   <名字>.svg        空白页用，动作演一次就停；wait.svg、boot.svg 是等待用的，一直循环。
//   still/<名字>.svg  同一张的静止版。放在 <img> 里的 SVG 读不到「减少动态效果」（Chromium 实测 2026-12-22），
//                     所以由 <picture> 的 media 换这一份，不能只靠图里的 @media。
// 致谢小卡的三张也在这里合成，写到 app/src/shared-ui/thanks/。
// 用法：node scripts/brand/scenes.mjs（改了身体或道具以后重跑，页面不用改）
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const D = path.join(ROOT, 'design/brand-2026-10-13/mascot/scenes/body-')
const MARK = path.join(ROOT, 'app/public/brand/mark.svg')
const OUT = path.join(ROOT, 'app/public/brand/scenes')
const C = { mist: '#F2FAF6', pale: '#DDF1E8', mint: '#72BFA4', dark: '#4FA189', ink: '#191D18', slate: '#6E828C', stone: '#8FA3AC', deep: '#4F6570', line: '#C9D6DB' }
let uid = 0
const nums = q => q.match(/-?[\d.]+/g).map(Number)
function body(id) {
  const file = D + id + '.svg'
  let s = fs.readFileSync(file, 'utf8'); const [w, h] = nums(s.match(/viewBox="([^"]+)"/)[1]).slice(2), k = 'o' + (++uid)
  s = s.replace(/^<svg[^>]*>|<\/svg>$/g, ''); const cid = s.match(/clipPath id="([^"]+)"/)[1]
  s = s.replaceAll(`id="${cid}"`, `id="${k}"`).replaceAll(`url(#${cid})`, `url(#${k})`)
  // 脸斑以外的小白块去掉
  s = s.replace(/(<path fill="#F2FAF6" d=")([^"]+)/, (_, a, d) => { const parts = d.split(/(?=M)/), size = q => { const x = nums(q).filter((_, i) => i % 2 === 0); return Math.max(...x) - Math.min(...x) }, m = Math.max(...parts.map(size)); return a + parts.filter(q => size(q) > m * .3).join('') })
  // 眼睛和胡须点分开：眼睛要会眨
  let eyes = ''; s = s.replace(/<g fill="#191D18">(.*?)<\/g>/, (_, g) => { const keep = []; for (const e of g.match(/<(circle|ellipse)[^>]*>/g) || []) { const n = Object.fromEntries([...e.matchAll(/(cx|cy|rx|ry|r)="([\d.]+)"/g)].map(m => [m[1], +m[2]])), r = Math.max(n.r || 0, n.rx || 0)
    if (r > 7.3 && r < 14) eyes += `<g transform="translate(${n.cx} ${n.cy})"><g class="eye">${e.replace(/cx="[^"]+"/, 'cx="0"').replace(/cy="[^"]+"/, 'cy="0"').replace(/rotate\((-?\d+)[^)]*\)/, 'rotate($1)')}</g></g>`
    else keep.push(n.rx && n.rx < 14 ? `<circle cx="${n.cx}" cy="${n.cy}" r="${((n.rx + n.ry) / 2).toFixed(1)}"/>` : e) } return `<g fill="${C.ink}">${keep.join('')}</g>` })
  const over = s.replace(/<clipPath.*?<\/clipPath>/, '')
  return { s: s + `<g fill="${C.ink}">${eyes}</g>`, over, w, h, k }
}
const pts = p => p.map(q => q.join(',')).join(' ')
const front = (b, tag, p) => `<clipPath id="${b.k + tag}"><polygon points="${pts(p)}"/></clipPath><g clip-path="url(#${b.k + tag})">${b.over}</g>`
const at = (x, y, k, inner) => `<g transform="translate(${x} ${y}) scale(${k})">${inner}</g>`
const wave = (x0, x1, y, a = 4, n = 80) => { let d = `M${x0} ${y}`; for (let x = x0; x < x1; x += n) d += `q${n / 4} ${-a} ${n / 2} 0t${n / 2} 0`; return d }
function water(x0, x1, y, h = 28) { const id = 'w' + (++uid), cx = (x0 + x1) / 2, r = (x1 - x0) / 2, dash = 'M' + [60, 190, 250, 400, 500].map((x, i) => `${x0 + x - 80} ${y + (i % 2 ? 17 : 11)}q10-3 ${[20, 34, 26, 38, 22][i] / 2} 0t${[20, 34, 26, 38, 22][i] / 2} 0`).join('M')
  return `<clipPath id="${id}"><path d="M${x0} ${y - 12}H${x1}V${y + 2}C${x1 - r * .12} ${y + h} ${cx + r * .5} ${y + h} ${cx} ${y + h}S${x0 + r * .12} ${y + h} ${x0} ${y + 2}Z"/></clipPath><g clip-path="url(#${id})"><path class="wv" d="${wave(x0 - 160, x1 + 80, y)}V${y + h + 8}H${x0 - 160}Z" fill="${C.pale}"/><path class="wd" d="${dash}" fill="none" stroke="${C.mint}" stroke-width="3" stroke-linecap="round"/></g>` }
const above = (y, inner) => { const id = 'a' + (++uid); return `<clipPath id="${id}"><rect x="-20" y="-40" width="680" height="${y + 40}"/></clipPath><g clip-path="url(#${id})">${inner}</g>` }
const E = 'cubic-bezier(.45,0,.55,1)'
const css = loop => { const n = loop ? 'infinite' : '2'; return `<style>.bob{transform-origin:320px 330px;animation:b 2.4s ${E} ${n}}@keyframes b{50%{transform:translateY(5px) rotate(.7deg)}}.wv{animation:w 2.4s linear ${n}}.wd{animation:w 2.4s linear ${n}}@keyframes w{to{transform:translateX(80px)}}.eye{animation:e ${loop ? '4.8s infinite 1.1s' : '1.5s 1 .9s'}}@keyframes e{0%,${loop ? 5 : 16}%,to{transform:none}${loop ? 2 : 7}%,${loop ? 3 : 9}%{transform:scaleY(.08)}}.pr{transform-origin:468px 0;animation:pr 4.8s infinite}.pl{transform-origin:468px 0;animation:pl 4.8s infinite}@keyframes pr{0%,55%{transform:none;opacity:0}60%{transform:none;opacity:1;animation-timing-function:cubic-bezier(.5,0,1,.6)}67%,to{transform:scaleX(0);opacity:1}}@keyframes pl{0%,67%{transform:scaleX(0);animation-timing-function:cubic-bezier(0,.4,.5,1)}76%{transform:none;opacity:1}80%,to{transform:none;opacity:0}}.lift{transform-origin:530px 380px;animation:l .9s cubic-bezier(.3,0,.2,1) .15s backwards}@keyframes l{0%{transform:rotate(-9deg)}}</style>` }
const svg = (inner, label, loop) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400"><title>${label}</title>${css(loop)}${inner}</svg>`
const S = {}
const stone = `<path d="M-90 8C-90-26-46-48 2-48S90-26 90 6 52 48 0 48-90 38-90 8Z" fill="${C.slate}"/><path d="M-62-14C-46-36-20-42 6-42S60-34 72-14C44-2 22 2-4 2S-46-2-62-14Z" fill="${C.stone}"/>`
const K = .2160 // 书脊的斜率：x = 468 - K·y
const book = turn => { const TL = [305, 180], ST = [424, 204], SB = [389, 366], BL = [276, 346], TR = [530, 138], BR = [474, 330]
  const lines = (a, b, c, d) => [0, 1, 2, 3].map(i => { const t = (i + 1.1) / 5, p = [a[0] + (d[0] - a[0]) * t, a[1] + (d[1] - a[1]) * t], q = [b[0] + (c[0] - b[0]) * t, b[1] + (c[1] - b[1]) * t], m = v => `${(p[0] + (q[0] - p[0]) * v).toFixed(1)} ${(p[1] + (q[1] - p[1]) * v).toFixed(1)}`; return `<path d="M${m(.16)}L${m(i === 3 ? .55 : .84)}"/>` }).join('')
  const page = (a, b, c, d, fill) => `<polygon points="${pts([a, b, c, d])}" fill="${fill}"/><g stroke="${C.line}" stroke-width="7" stroke-linecap="round">${lines(a, b, c, d)}</g>`
  const turning = (cls, inner) => `<g transform="matrix(1 0 ${-K} 1 0 0)"><g class="${cls}"><g transform="matrix(1 0 ${K} 1 0 0)">${inner}</g></g></g>`
  return `<polygon points="298,172 424,196 389,376 266,354" fill="${C.slate}"/><polygon points="424,196 540,128 482,338 389,376" fill="${C.slate}"/>${page(TL, ST, SB, BL, C.mist)}${page(ST, TR, BR, SB, '#fff')}${turn ? turning('pr', page(ST, TR, BR, SB, '#E9F0F0')) + turning('pl', page(TL, ST, SB, BL, '#E9F0F0')) : ''}` }
const floats = (id, props, label) => loop => { const b = body(id); return svg(`${above(330, `<g class="bob">${at(84, 54, .5, b.s + props(b, loop))}</g>`)}${water(40, 600, 322)}`, label, loop) }
const paw = b => front(b, 'n', [[284, 250], [376, 250], [376, 318], [340, 340], [284, 346]])
S.read = floats('read', (b, loop) => book(loop) + front(b, 'n', [[268, 236], [352, 236], [352, 356], [268, 356]]) + front(b, 'f', [[455, 222], [545, 222], [545, 334], [462, 334]]), '獭獭漂在水面上看书')
S.done = floats('float', b => `<g transform="translate(372 279)">${stone}</g>` + paw(b), '獭獭抱着石头漂在水面上休息')
S.listening = floats('float', b => `<g transform="translate(372 279)">${stone}</g>${paw(b)}<path d="M86 150C84 96 112 44 172 26" fill="none" stroke="${C.slate}" stroke-width="20" stroke-linecap="round"/><rect x="36" y="128" width="92" height="104" rx="42" fill="${C.slate}"/><rect x="50" y="142" width="58" height="76" rx="28" fill="${C.stone}"/>`, '獭獭戴着耳机漂在水面上')
S.mistakes = loop => { const b = body('flip'), T = [64, 62, .5]
  return svg(`<path d="M52 368C52 326 110 302 178 296C250 290 340 292 410 304C482 314 588 326 588 362C588 378 572 382 540 382H96C66 382 52 382 52 368Z" fill="${C.slate}"/><path d="M398 324C430 318 500 326 536 342C510 354 440 352 404 338Z" fill="${C.deep}"/>${at(...T, b.s)}<g class="lift"><path d="M404 266C426 260 470 274 502 302C524 322 536 342 526 350C510 358 470 342 438 316C412 296 392 272 404 266Z" fill="${C.stone}"/><path d="M399 274C402 292 424 312 446 326C474 344 508 360 526 350C520 366 486 358 452 338C424 322 396 294 399 274Z" fill="${C.deep}"/></g>${at(...T, front(b, 'p', [[640, 340], [730, 340], [730, 425], [640, 425]]))}`, '獭獭掀开一块石头看下面', loop) }
const ledge = `<path d="M40 340C40 318 66 310 100 310H540C576 310 600 318 600 342C600 368 578 376 540 376H100C62 376 40 366 40 340Z" fill="${C.slate}"/>`
const desk = (props, label) => loop => { const b = body('desk'); return svg(`${ledge}${at(116, 40, .52, b.s + props + front(b, 'n', [[440, 527], [700, 527], [700, 640], [440, 640]]))}`, label, loop) }
const sheet = inner => `<polygon points="330,528 640,528 580,628 256,628" fill="#fff"/><polygon points="256,628 580,628 578,637 251,637" fill="${C.line}"/>${inner}`
S.draft = desk(sheet(''), '獭獭撑着头看一张白纸')
// 写字帖：趴在石头上写。前臂是单独手写的一层，和笔一起往右走一小段，字跟着写出来；身体里原来那只爪子被纸和一小块远侧手臂盖住
S.copybook = loop => { const b = body('write')
  const paper = `<polygon points="676,350 712,338 700,366 684,392 670,392" fill="${C.pale}"/><polygon points="714,337 750,384 750,392 684,392 700,366" fill="${C.dark}"/><polygon points="676,388 898,398 850,540 588,528" fill="#fff"/><polygon points="588,528 850,540 847,550 583,538" fill="${C.line}"/><g stroke="${C.stone}" stroke-width="5" stroke-linecap="round"><path d="M688 426L866 434M662 466L852 474M638 506L838 514"/></g>`
  const pen = `<g transform="translate(772 461) rotate(65)"><path d="M0 0L-26-11V11Z" fill="${C.ink}"/><rect x="-184" y="-11" width="162" height="22" rx="11" fill="${C.deep}"/><rect x="-38" y="-11" width="12" height="22" fill="${C.stone}"/></g>`
  const arm = `<path d="M626 353C650 355 668 353 690 353C724 353 748 374 747 396C746 414 728 422 700 422C680 412 650 416 626 420Z" fill="${C.mint}"/>`
  return svg(`<g transform="translate(40 32) scale(.56)"><path d="M40 552C36 516 60 486 110 462C200 420 300 404 420 408C560 412 700 372 862 374C934 376 964 430 966 500C968 562 940 584 860 592C640 604 330 604 120 592C60 588 40 580 40 552Z" fill="${C.slate}"/>${b.s}${paper}<path class="ink" pathLength="1" d="M696 460${'c16-6 22-28 13-30c-8-2-13 22 4 30'.repeat(3)}c10 2 16-1 24 1" fill="none" stroke="${C.ink}" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"/><g class="pen">${pen}${arm}</g>${front(b, 'f', [[792, 382], [900, 382], [900, 412], [792, 412]])}</g>`, '獭獭趴着写字帖', loop)
    .replace('<style>', `<style>.pen{animation:p 1.8s linear .5s backwards}@keyframes p{0%{transform:translate(-74px,0)}13%{transform:translate(-60px,-14px)}27%{transform:translate(-57px,0)}40%{transform:translate(-43px,-14px)}54%{transform:translate(-40px,0)}67%{transform:translate(-26px,-14px)}81%{transform:translate(-23px,0)}}.ink{stroke-dasharray:1;animation:k 1.8s linear .5s backwards}@keyframes k{0%{stroke-dashoffset:1}}`) }
// 单词卡：一爪举着一张看，另一爪拎着卡环；卡环晃两下
const cardAt = (x, y, w, h, r, word = '') => `<g transform="translate(${x} ${y}) rotate(${r})"><rect x="${-w / 2}" y="${-h / 2}" width="${w}" height="${h}" rx="20" fill="${C.slate}"/><rect x="${-w / 2 + 9}" y="${-h / 2 + 9}" width="${w - 18}" height="${h - 18}" rx="12" fill="#fff"/>${word}</g>`
S.words = loop => { const b = body('card')
  const word = `<g stroke-linecap="round"><path d="M-50-14H26" stroke="${C.ink}" stroke-width="14"/><path d="M-50 20H50" stroke="${C.line}" stroke-width="11"/></g>`
  const ring = `<g class="swing"><g transform="translate(440 520)">${cardAt(-52, 116, 98, 142, 14)}${cardAt(-14, 124, 98, 142, 4)}${cardAt(42, 118, 102, 146, -10, `<path d="M-24-22H24" stroke="${C.ink}" stroke-width="11" stroke-linecap="round"/><path d="M-24 6H24M-24 30H10" stroke="${C.line}" stroke-width="9" stroke-linecap="round"/>`)}<circle r="46" cy="6" fill="none" stroke="${C.deep}" stroke-width="13"/></g></g>`
  return svg(`<g transform="translate(176 14) scale(.366)"><path d="M12 952C12 892 84 862 200 842C330 820 490 820 606 848C690 868 726 902 726 948C726 986 664 992 560 994H160C60 992 12 990 12 952Z" fill="${C.slate}"/>${b.s}${cardAt(652, 196, 212, 146, 7, word)}${front(b, 'f', [[560, 262], [700, 262], [700, 420], [560, 420]])}${ring}${front(b, 'n', [[380, 440], [420, 445], [440, 456], [450, 470], [449, 486], [438, 499], [380, 500]])}</g>`, '獭獭举着一张单词卡看', loop)
    .replace('<style>', `<style>.swing{transform-origin:440px 500px;animation:g 1.2s ${E} 2}@keyframes g{25%{transform:rotate(3deg)}75%{transform:rotate(-3deg)}}`) }
S.saved = loop => svg(at(180, 6, .2, body('sit').s), '獭獭坐在石头上', loop)
S['not-found'] = loop => { const b = body('swim'); b.s = b.s.replace(/<path fill="#6E828C"[^>]*>/, ''); return svg(`<g class="up">${at(60, 60, .56, b.s)}</g>`, '獭獭从水面探出来看一眼', loop).replace('0 0 640 400', '50 44 600 220').replace('<style>', '<style>.up{animation:u .7s cubic-bezier(.2,.7,.2,1) backwards}@keyframes u{0%{transform:translateY(210px)}}') }
// 贝壳：合着 = 暂时打不开；空壳 = 已经不在了。道具，不是角色
const pond = (rx = 170) => `<path d="M${320 - rx} 330C${320 - rx} 314 ${320 - rx * .5} 306 320 306S${320 + rx} 314 ${320 + rx} 330 ${320 + rx * .5} 356 320 356 ${320 - rx} 346 ${320 - rx} 330Z" fill="${C.pale}"/>`
const P2 = (r, a) => `${(r * Math.cos(a)).toFixed(1)} ${(r * Math.sin(a)).toFixed(1)}`
const A = i => (-172 + 164 * i / 7) * Math.PI / 180
const fan = (R, bulge = 1.09) => { let d = `M0 0L${P2(R * .93, A(0))}`; for (let i = 0; i < 7; i++) d += `Q${P2(R * bulge * 1.07, (A(i) + A(i + 1)) / 2)} ${P2(R, A(i + 1))}`; return d + 'Z' }
const ribs = (r0, r1, w0, w1) => Array.from({ length: 7 }, (_, i) => { const m = (A(i) + A(i + 1)) / 2; return `M${P2(r0, m - w0)}L${P2(r1, m - w1)}Q${P2(r1 + 13, m)} ${P2(r1, m + w1)}L${P2(r0, m + w0)}Z` }).join('')
const hinge = c => `<path d="M-46-16C-30-22 30-22 46-16L36 12C20 18-20 18-36 12Z" fill="${c}"/>`
S.offline = loop => svg(`${pond()}<g transform="translate(320 322)"><path d="${fan(196)}" fill="${C.slate}"/><path d="${ribs(44, 172, .1, .115)}" fill="${C.stone}"/>${hinge(C.deep)}</g>`, '合着的贝壳', loop)
S.gone = loop => svg(`${pond(200)}<g transform="translate(320 290)"><path d="${fan(176)}" fill="${C.slate}"/><path d="${fan(156)}" fill="${C.mist}"/><path d="${ribs(40, 128, .05, .06)}" fill="${C.pale}"/></g><g transform="translate(320 278) scale(1.04 -.34)"><path d="${fan(176)}" fill="${C.deep}"/></g><g transform="translate(320 272) scale(1.04 -.34)"><path d="${fan(176)}" fill="${C.slate}"/><path d="${fan(158)}" fill="${C.mist}"/><path d="${ribs(40, 128, .05, .06)}" fill="${C.pale}"/></g>`, '空的贝壳', loop)
// 开站：标志从水里浮上来，之后跟着水轻轻起伏，隔几秒眨一次眼
S.boot = () => { let m = fs.readFileSync(MARK, 'utf8').replace(/<!--[\s\S]*?-->/g, '').replace(/<title>.*?<\/title>/, '').replace(/^<svg[^>]*>|<\/svg>\s*$/g, '').replace(/<ellipse cx="([\d.]+)" cy="([\d.]+)" ([^/]*)\/>/g, '<g transform="translate($1 $2)"><ellipse class="eye" $3/></g>')
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 150"><title>獭石</title><style>.up{animation:u .8s cubic-bezier(.2,.75,.25,1) .3s backwards}@keyframes u{0%{transform:translateY(86px)}}.bm{animation:b 2.4s ${E} 1.1s infinite}@keyframes b{50%{transform:translateY(3px)}}.wv,.wd{animation:w 2.4s linear infinite}@keyframes w{to{transform:translateX(80px)}}.eye{animation:e 4.8s infinite 1.6s}@keyframes e{0%,5%,to{transform:none}2%,3%{transform:scaleY(.08)}}</style>${above(118, `<g class="up"><g class="bm">${at(60, 42, .1296, `<g transform="translate(-49.5 -105.5)">${m}</g>`)}</g></g>`)}${water(20, 220, 112, 20)}</svg>` }

// 静止版：去掉样式和动画用的类名
const still = s => s.replace(/<style>.*?<\/style>/s, '').replace(/ class="[^"]*"/g, '')
fs.mkdirSync(path.join(OUT, 'still'), { recursive: true })
const write = (name, art, quiet = art) => {
  const moving = art.includes(' class="') ? art : still(art) // 贝壳不动，不带样式
  fs.writeFileSync(path.join(OUT, `${name}.svg`), moving + '\n')
  fs.writeFileSync(path.join(OUT, 'still', `${name}.svg`), still(quiet) + '\n')
}
for (const name of Object.keys(S)) {
  uid = 0
  if (name === 'read') write('wait', S.read(true), S.read(false))
  else write(name, S[name](false))
}

// 致谢小卡（ThanksMoment，72px 高）：正面半身，看着你，两爪从两边捧住东西递过来（Owner 2026-12-22：「能不能对着屏幕，对着用户呢」）。
// 身子、东西、爪子分三层：东西在 #held 里夹在中间，由 thanksMoment.css 让它从爪子后面升起来
const FIVE = i => (-90 + 72 * i) * Math.PI / 180
const ring = (r, f) => [0, 1, 2, 3, 4].map(i => f((r * Math.cos(FIVE(i))).toFixed(1), (r * Math.sin(FIVE(i))).toFixed(1))).join('')
const HELD = {
  scallop: `<g transform="translate(355 838) scale(1.42 1.86)"><path d="${fan(150)}" fill="${C.slate}"/><path d="${ribs(40, 124, .07, .09)}" fill="${C.mist}"/><path d="M-34-12C-22-17 22-17 34-12L27 10C14 14-14 14-27 10Z" fill="${C.deep}"/></g>`,
  flower: `<path d="M355 640V880" fill="none" stroke="${C.slate}" stroke-width="26" stroke-linecap="round"/><path d="M355 826C300 832 246 800 232 736C300 730 352 764 355 826ZM355 826C410 832 464 800 478 736C410 730 358 764 355 826Z" fill="${C.slate}"/><g transform="translate(355 584) scale(1.6)">${ring(58, (x, y) => `<circle cx="${x}" cy="${y}" r="50" fill="${C.slate}"/>`)}${ring(58, (x, y) => `<circle cx="${x}" cy="${y}" r="36" fill="#fff"/>`)}<circle r="54" fill="#fff"/><circle r="24" fill="${C.slate}"/></g>`,
  starfish: `<g transform="translate(355 664) scale(1.62)"><path d="M${Array.from({ length: 10 }, (_, k) => { const a = (-90 + 36 * k) * Math.PI / 180, r = k % 2 ? 52 : 104; return `${(r * Math.cos(a)).toFixed(1)} ${(r * Math.sin(a)).toFixed(1)}` }).join('L')}Z" fill="${C.slate}" stroke="${C.slate}" stroke-width="42" stroke-linejoin="round"/><g fill="${C.mist}"><circle r="15"/>${ring(48, (x, y) => `<circle cx="${x}" cy="${y}" r="10"/>`)}${ring(84, (x, y) => `<circle cx="${x}" cy="${y}" r="8"/>`)}</g></g>`,
}
const THANKS = path.join(ROOT, 'app/src/shared-ui/thanks')
// 内联进网页，剪裁的编号要和别的图错开
const layer = id => fs.readFileSync(D + id + '.svg', 'utf8').replace(/<\/?svg[^>]*>/g, '').replaceAll('givec', 'eqb-thanks-body')
for (const [name, held] of Object.entries(HELD)) {
  const water = `<path d="M4 912C4 888 30 880 64 882Q94 874 124 882T184 882T244 882T304 882T364 882T424 882T484 882T544 882T604 882L646 882C680 880 706 890 706 906C706 924 672 930 632 930H74C28 930 4 928 4 912Z" fill="${C.pale}"/>`
  fs.writeFileSync(path.join(THANKS, `otter-${name}.svg`), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 6 710 926"><clipPath id="eqb-thanks-waterline"><path d="M0 0H710V912H0Z"/></clipPath><g clip-path="url(#eqb-thanks-waterline)">${layer('give')}<g id="held">${held}</g>${layer('give-paws')}</g>${water}</svg>\n`)
}

// 登录页：往下潜的一只（LoginPage 内联，画布和原来一样大，位置和摆动都在 LoginPage.css）
uid = 95
fs.writeFileSync(path.join(ROOT, 'app/src/auth/login-otter.svg'), still(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1015"><g transform="translate(524 476) rotate(-9) scale(1.02) translate(-524 -368)">${body('dive').s}</g></svg>`) + '\n')
