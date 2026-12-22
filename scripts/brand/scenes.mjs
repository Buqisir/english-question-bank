#!/usr/bin/env node
// 空白页、等待和开站用的场景图（BRAND.md §4.7、第 133 条，BUB-583）：身体 + 手写道具 + 水面或石头，合成带动画的 SVG。
//
// 身体在 design/brand-2026-10-13/mascot/scenes/body-*.svg（按「甲」的草图描成少段曲线），道具、水面、石头写在本文件里。
// 输出到 app/public/brand/scenes/，画布 640×400：
//   <名字>.svg        空白页用，动作演一次就停；wait.svg、boot.svg 是等待用的，一直循环。
//   still/<名字>.svg  同一张的静止版。放在 <img> 里的 SVG 读不到「减少动态效果」（Chromium 实测 2026-12-22），
//                     所以由 <picture> 的 media 换这一份，不能只靠图里的 @media。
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
S.copybook = desk(sheet(`<g stroke="${C.stone}" stroke-width="4" stroke-linecap="round"><path d="M322 556H470M308 580H470M292 604H568"/></g>`) + `<g transform="translate(690 566) rotate(-24)"><rect x="-70" y="-9" width="118" height="18" rx="9" fill="${C.deep}"/><path d="M-70-9L-96 0L-70 9Z" fill="${C.mist}"/><rect x="26" y="-9" width="10" height="18" fill="${C.stone}"/></g>`, '獭獭撑着头看一张字帖')
S.words = desk(`<g><polygon points="306,536 508,536 474,626 262,626" fill="${C.line}"/><polygon points="314,526 516,526 482,616 270,616" fill="#fff"/><g stroke-linecap="round"><path d="M338 556H424" stroke="${C.ink}" stroke-width="9"/><path d="M322 584H462" stroke="${C.line}" stroke-width="7"/></g><circle cx="494" cy="542" r="6" fill="${C.slate}"/></g>`, '獭獭撑着头看一张单词卡')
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
