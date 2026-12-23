#!/usr/bin/env node
// 手册 05、20 页的三张规范图：标志各尺寸、真实顶栏和标签、小尺寸怎么挑（BRAND.md §3.1，第 102、136 条）。
// 全部取现行文件直接排，改了标志重跑就行。
// 用法：MANUAL_FONTSOURCE_DIR=<node_modules> node scripts/brand/logo-sheets.mjs [真实顶栏截图.png]
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { ROOT } from './otter-parts.mjs'

const { chromium } = createRequire(import.meta.url)('playwright')
const B = path.join(ROOT, 'design/brand-2026-10-13')
const uri = f => `data:image/${f.endsWith('.svg') ? 'svg+xml' : 'png'};base64,${fs.readFileSync(path.isAbsolute(f) ? f : path.join(B, f)).toString('base64')}`
const img = (f, h, cls = '') => `<img class="${cls}" src="${uri(f)}" style="height:${h}px">`
const FONT = process.env.MANUAL_FONTSOURCE_DIR
const face = FONT ? fs.readFileSync(path.join(FONT, '@fontsource-variable/noto-sans-sc/index.css'), 'utf8').replaceAll('url(./', `url(file://${FONT}/@fontsource-variable/noto-sans-sc/`) : ''
const css = `${face}*{box-sizing:border-box;margin:0}body{font:14px/1.7 "PingFang SC","Noto Sans SC Variable",sans-serif;color:#191D18;background:#fff}.px{image-rendering:pixelated}h2{font-size:14px;font-weight:600;margin:0 0 8px}small{display:block;font-size:12px;color:#60665C;margin-top:4px}.r{display:flex;gap:12px}.b{border-radius:8px;display:flex;align-items:center;gap:14px;padding:10px 14px;background:#F1F5F7}.w{background:#fff;box-shadow:inset 0 0 0 1px #E3E8DF}.k{background:#191D18;color:#fff}`
const V = 'logo/mint/mark.svg', K = 'logo/mark-mono.svg'
const sizes = f => [56, 32, 20].map(h => img(f, h)).join('')
const cell = (cls, inner, label) => `<div style="flex:1"><div class="b ${cls}">${inner}</div><small>${label}</small></div>`
const logo = `<div style="width:570px;height:603px;padding:18px 20px">
<h2>标志 · 雾薄荷 #72BFA4 · 56 / 32 / 20px 高</h2>
<div class="r">${cell('', sizes(V), '雾薄荷 · 桌面')}${cell('w', sizes(V), '雾薄荷 · 白纸')}</div>
<div class="r" style="margin-top:8px">${cell('w', sizes(K), '墨色单色 · 白纸')}${cell('k', sizes(V), '雾薄荷 · 墨底（对比 7.89）')}</div>
<h2 style="margin-top:16px">逐格画版 · 大的看格子，小的是原尺寸</h2>
<div class="r" style="align-items:flex-end">${[['logo/mint/mark-32.svg', 96, 32, ''], ['logo/mint/mark-16.svg', 64, 16, ''], ['logo/mark-32-mono.svg', 64, 32, 'w']].map(([f, a, b, c]) => `<div class="b ${c}" style="padding:4px 10px">${img(f, a, 'px')}</div>${img(f, b, 'px')}`).join('')}</div>
<h2 style="margin-top:16px">安全距离</h2>
<div class="r"><div class="b" style="padding:10px"><div style="border:1.5px dashed #72BFA4;padding:16px">${img(V, 64)}</div></div><div style="font-size:13px;color:#60665C;flex:1">四周至少留 ¼ 标志高，虚线以内不放字和别的图形。矢量最小 20px 高，再小用逐格画版。雾薄荷对桌面底只有 1.97，靠墨色的眼鼻和 ∴ 认出来；不放在深薄荷上（2.80）。</div></div></div>`
const tab = (dark, icon, on) => `<div style="display:flex;align-items:center;gap:8px;height:32px;padding:0 12px;border-radius:8px 8px 0 0;font-size:12px;background:${on ? (dark ? '#3C4043' : '#fff') : 'transparent'};color:${dark ? '#E8EAED' : '#3C4043'}">${icon}獭石 · 英语题库</div>`
const strip = (dark, icon) => `<div style="background:${dark ? '#202124' : '#DEE1E6'};padding:6px 8px 0;display:flex;border-radius:8px">${tab(dark, icon, true)}${tab(dark, icon, false)}</div>`
const APP = path.join(ROOT, 'app/public')
const shot = process.argv[2]
const real = `<div style="width:498px;height:400px;padding:16px"><h2>顶栏（真页面）</h2>${shot ? `<img src="${uri(path.resolve(shot))}" style="width:466px;border-radius:8px;display:block">` : ''}
<h2 style="margin-top:14px">浏览器标签</h2><div style="display:grid;gap:8px">${strip(false, img(APP + '/favicon-32.png', 16))}${strip(true, img(APP + '/favicon-32.png', 16))}</div>
<h2 style="margin-top:14px">手机主屏幕</h2><div class="r" style="align-items:center">${[60, 48, 32].map(h => `<img src="${uri(APP + '/apple-touch-icon.png')}" style="height:${h}px;border-radius:22.5%">`).join('')}<span style="font-size:12px;color:#60665C">60 / 48 / 32px，圆角由系统切</span></div></div>`
const row = (name, a, b, dark) => `<div class="b ${dark ? 'k' : 'w'}" style="padding:8px 14px;gap:18px"><span style="width:92px;font-size:12px">${name}</span>${a}<span style="flex:1"></span>${b}</div>`
const pick = (f16, f32, v, n, dark) => row(n, `${img(f16, 16, 'px')}${img(f32, f32.includes('head') ? 32 : 32, 'px')}`, `${img(v, 16)}${img(v, 24)}${img(v, 40)}`, dark)
const small = `<div style="width:539px;height:400px;padding:16px"><h2>小尺寸 · 左边逐格画版 16、32，右边矢量 16、24、40</h2><div style="display:grid;gap:8px">
${pick('logo/mint/mark-16.svg', 'logo/mint/mark-32.svg', V, '图形标志')}${pick('logo/mint/mark-16.svg', 'logo/mint/mark-32.svg', V, '标志 · 墨底', true)}${pick('logo/mark-16-mono.svg', 'logo/mark-32-mono.svg', K, '墨色单色')}${pick('mascot/small/otter-head-16.svg', 'mascot/small/otter-head-32.svg', 'mascot/otter-head.svg', '行内小头像')}${row('App 图标', `${img('mascot/small/app-icon-16.svg', 16)}${img('mascot/small/app-icon-32.svg', 32)}`, `${img('mascot/app-icon.svg', 16)}${img('mascot/app-icon.svg', 24)}${img('mascot/app-icon.svg', 40)}`)}</div></div>`
const b = await chromium.launch({ executablePath: fs.existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined })
try {
  const p = await (await b.newContext({ deviceScaleFactor: 2, viewport: { width: 600, height: 640 } })).newPage()
  const tmp = path.join(process.env.TMPDIR || '/tmp', `logo-sheets-${process.pid}.html`)
  for (const [name, html] of [['logo-sheet-2026-12-23', logo], ['logo-real-2026-12-23', real], ['small-sizes-2026-12-23', small]]) {
    fs.writeFileSync(tmp, `<meta charset="utf-8"><style>${css}</style>${html}`)
    await p.goto('file://' + tmp); await p.evaluate(() => document.fonts.ready)
    await p.locator('body > div').screenshot({ path: path.join(B, `evidence/${name}.png`) })
  }
  fs.unlinkSync(tmp)
} finally { await b.close() }
