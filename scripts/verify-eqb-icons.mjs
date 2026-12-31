#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'
import { all, passage } from '../design/icon-system-2026-09-15/icons-v3.mjs'

const root = new URL('../', import.meta.url).pathname
const require = createRequire(new URL('../app/package.json', import.meta.url))
const { createElement } = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const { chromium } = require('playwright')
// 反白：选中态有自己的实心图（design/icon-system-v2-2026-11-02/selected.md，Owner 2026-12-27）。加一枚就在这里登记。
const SOLID = ['armchair', 'book-open', 'eye', 'folder', 'headphones', 'info-circle', 'list', 'maximize', 'note-card', 'notebook', 'otter-dictionary', 'palette', 'paper', 'paper-download', 'paper-x', 'papers', 'pause-circle', 'pin', 'presentation', 'refresh-cw', 'sentence-analysis', 'settings', 'sliders', 'star', 'target', 'volume']
// 有反白图的图标把两张都画出来、一张透明（淡过去，Owner 2026-12-27）；下面只量看得见的那张。
const shownFace = (markup) => markup.replace(/<g class="eqb-icon-face" opacity="(\d)">(.*?)<\/g>/g, (_, opacity, inner) => opacity === '1' ? inner : '')
const files = (await readdir(join(root, 'app/src/icons/generated'))).filter((file) => file.endsWith('.tsx'))
const temp = await mkdtemp(join(tmpdir(), 'eqb-icons-'))
const vite = await createServer({ root: join(root, 'app'), logLevel: 'error', server: { middlewareMode: true }, appType: 'custom' })
let browser

try {
  const samples = []
  for (const file of files) {
    const module = await vite.ssrLoadModule(`/src/icons/generated/${file}`)
    const Icon = Object.values(module)[0]
    for (const [size, stroke] of [[16, 2.25], [19, 2.25], [20, 2], [23, 2], [24, 1.75], [32, 1.5], [40, 1.5]]) {
      samples.push({ name: file.slice(0, -4), size, stroke,
        line: shownFace(renderToStaticMarkup(createElement(Icon, { size, variant: 'line' }))),
        fill: shownFace(renderToStaticMarkup(createElement(Icon, { size, variant: 'fill' }))),
        plain: renderToStaticMarkup(createElement(Icon, { size })),
      })
    }
  }
  browser = await chromium.launch({ channel: 'chromium', executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
  const page = await browser.newPage()
  const failures = await page.evaluate(({ samples, SOLID }) => {
    const failures = []
    const parser = new DOMParser()
    // Tiers from 20px up use a stroke thinner than 2.25 (Owner 2026-11-03: 20 -> 2, 24 -> 1.75, 32+ -> 1.5); geometry is unchanged,
    // so the visible gap widens by exactly the stroke reduction. Upper bounds allow that, nothing more.
    const displayRelief = (stroke) => Math.max(0, 2.25 - stroke)
    // Independent semantic expectations: these dots are the glyph, not decoration.
    // EyeOff B omits its pupil; ListMusic E2 uses an ear with no notehead.
    const dots = { ellipsis: 3, grip: 6, eye: 1, 'eye-off': 0, 'info-circle': 1, 'help-circle': 1, 'alert-triangle': 1, 'list-music': 0, 'otter-dictionary': 2 }
    for (const sample of samples) {
      const parse = (markup) => parser.parseFromString(markup, 'image/svg+xml').documentElement
      const line = parse(sample.line)
      const fill = parse(sample.fill)
      fill.querySelector('g[fill-opacity="0.16"]')?.remove()
      // 反白图是另画的实心图：不带 16% 淡底，和线条版不是同一组笔画。其余图标的 fill 必须保住线条。
      const solid = SOLID.includes(sample.name)
      if (sample.plain !== sample.line) failures.push(`${sample.name}/${sample.size}: without a variant, draw the line version only`)
      if (solid) {
        if (/fill-opacity/.test(sample.fill) || !fill.querySelector('[fill="currentColor"]') && sample.name !== 'refresh-cw' || line.innerHTML === fill.innerHTML) failures.push(`${sample.name}/${sample.size}: the selected state needs its own solid drawing, without a tint`)
      } else if (!line.children.length || line.innerHTML !== fill.innerHTML) failures.push(`${sample.name}/${sample.size}: fill lost line geometry`)
      for (const svg of [line, fill]) {
        // Every glyph, Copy included, follows the shared size tiers (Owner 2026-11-02: one pen for the whole set).
        if (svg.getAttribute('stroke-width') !== String(sample.stroke)) failures.push(`${sample.name}/${sample.size}: wrong stroke tier`)
        if (sample.name in dots && !(solid && svg === fill) && svg.querySelectorAll('circle[fill="currentColor"][stroke="none"]').length !== dots[sample.name]) failures.push(`${sample.name}/${sample.size}: wrong semantic dot count`)
      }
      if (sample.name === 'play') {
        document.body.appendChild(line)
        const outline = line.querySelector('path')
        const d = outline?.getAttribute('d') ?? ''
        if (line.children.length !== 1 || (d.match(/[mM]/g) ?? []).length !== 1 || !/[zZ]\s*$/.test(d)) {
          failures.push(`play/${sample.size}: retain one closed triangle, without a gap or an extra mark`)
        } else {
          const box = outline.getBBox()
          if (Math.abs(box.x - 3.429) > 0.01 || Math.abs(box.width - 18.095) > 0.03 || Math.abs(box.y + box.height / 2 - 12) > 0.01 || box.height < 19.0 || box.height > 19.2) failures.push(`play/${sample.size}: retain the original envelope and horizontal symmetry, not a squashed triangle`)
          const points = Array.from({ length: 2001 }, (_, i) => outline.getPointAtLength(outline.getTotalLength() * i / 2000))
          for (const y of [11, 13]) {
            const crossings = points.slice(1).flatMap((b, i) => {
              const a = points[i]
              return a.y !== b.y && (a.y - y) * (b.y - y) <= 0
                ? [a.x + (b.x - a.x) * (y - a.y) / (b.y - a.y)] : []
            })
            const retreat = box.x + box.width - Math.max(...crossings)
            // A tighter nose retreats faster than the old broad tip (~0.16) away from its apex.
            if (retreat < 0.25 || retreat > 0.5) failures.push(`play/${sample.size}: retain the selected tighter but rounded front (${retreat})`)
          }
          // Rear crown remains broad. Uniformly tightening all three corners violates the selection.
          const rear = points.filter((p) => p.y < 12 && Math.abs(p.x - 4) < 0.025)
          const rearY = Math.min(...rear.map((p) => p.y))
          if (rearY < 3.3 || rearY > 3.75) failures.push(`play/${sample.size}: preserve the rounded rear shoulder (${rearY})`)
          if (parse(sample.fill).querySelector('g path')?.getAttribute('d') !== d) failures.push(`play/${sample.size}: fill must follow the same selected contour`)
        }
        line.remove()
      }
      if (sample.name === 'pause') {
        document.body.appendChild(line)
        const bars = [...line.querySelectorAll('path')]
        if (line.children.length !== 2 || bars.length !== 2 || bars.some((bar) => !/[zZ]\s*$/.test(bar.getAttribute('d')))) {
          failures.push(`pause/${sample.size}: retain two closed hollow bars, no extra marks`)
        } else {
          const [left, right] = bars.map((bar) => bar.getBBox())
          const gap = right.x - left.x - left.width - sample.stroke
          // 第 4 组 B「与播放同高」：中缝不动，两柱从 6.6 收到 5.1；旧的宽柱应当不过。
          if (gap < 2.1 || gap > 2.85 + displayRelief(sample.stroke) || left.width < 5.0 || left.width > 5.2) failures.push(`pause/${sample.size}: preserve B's clearer middle gap and slimmer bars (${gap})`)
          if (Math.abs(left.width - right.width) > 0.01 || Math.abs(left.x + right.x + right.width - 24) > 0.01 || Math.abs(left.y - right.y) > 0.01 || Math.abs(left.height - right.height) > 0.01 || Math.abs(left.y - 2.476) > 0.01 || Math.abs(left.height - 19.048) > 0.01) failures.push(`pause/${sample.size}: equal, centered, parallel bars must retain their height`)
          const backgrounds = [...parse(sample.fill).querySelectorAll('g path')]
          if (backgrounds.length !== 2 || backgrounds.some((path, i) => path.getAttribute('d') !== bars[i].getAttribute('d'))) failures.push(`pause/${sample.size}: tint the same two bars, never fill the center gap`)
        }
        line.remove()
      }
      if (sample.name === 'volume') {
        document.body.appendChild(line)
        const [body, arc] = line.querySelectorAll('path')
        if (line.children.length !== 2 || !arc || !/[zZ]\s*$/.test(body.getAttribute('d')) || /[zZ]/.test(arc.getAttribute('d'))) {
          failures.push(`volume/${sample.size}: retain one closed speaker and one open sound arc`)
        } else {
          const box = arc.getBBox()
          // B is taller without pushing its nose outward. The old 6.962-high arc must fail.
          if (box.height < 8.3 || box.height > 8.7 || box.width < 1.6 || box.width > 1.9 || Math.abs(box.y + box.height / 2 - 12) > 0.02 || Math.abs(box.x + box.width - 21.4) > 0.1) failures.push(`volume/${sample.size}: retain B's taller, flatter centered arc`)
        }
        line.remove()
      }
      if (sample.name === 'shuffle') {
        document.body.appendChild(line)
        const [back, front, tips] = line.querySelectorAll('path')
        const pieces = back?.getAttribute('d').match(/[Mm][^Mm]*/g) ?? []
        if (line.children.length !== 3 || pieces.length !== 2 || !front || !tips) {
          failures.push(`shuffle/${sample.size}: one front route and two interrupted rear pieces, no added marks`)
        } else {
          if (front.getAttribute('d') !== 'M3.5 17.5h2.8c5.4 0 5.4-11 10.8-11h3.4' || tips.getAttribute('d') !== 'm17.5 3.5 3 3-3 3M17.5 14.5l3 3-3 3') failures.push(`shuffle/${sample.size}: preserve the ascending curve and attached arrowheads`)
          if (sample.line !== sample.fill || line.getAttribute('stroke-linecap') !== 'round') failures.push(`shuffle/${sample.size}: round exposed ends and identical line/fill without a tint or mask`)
          if (!front.isPointInStroke(new DOMPoint(11.7, 12)) || back.isPointInStroke(new DOMPoint(11.7, 12))) failures.push(`shuffle/${sample.size}: only the ascending route crosses the center`)
          const points = Array.from({ length: 1601 }, (_, i) => front.getPointAtLength(front.getTotalLength() * i / 1600))
          const ends = pieces.map((d, i) => {
            const piece = document.createElementNS('http://www.w3.org/2000/svg', 'path')
            piece.setAttribute('d', d)
            line.append(piece)
            const end = piece.getPointAtLength(i === 0 ? piece.getTotalLength() : 0)
            const gap = Math.min(...points.map((point) => Math.hypot(point.x - end.x, point.y - end.y))) - sample.stroke
            // B's tight crossing clearance: ~1.08 at 24px, ~1.58 at the thin tier.
            // Reject both merged crossings and excessive fragmentation.
            if (gap < 1 || gap > 1.7 + displayRelief(sample.stroke) || getComputedStyle(piece).strokeWidth !== `${sample.stroke}px`) failures.push(`shuffle/${sample.size}: keep the selected two-tier crossing clearance (${gap})`)
            piece.remove()
            return end
          })
          if (Math.abs(ends[0].x + ends[1].x - 23.4) > 0.01 || Math.abs(ends[0].y + ends[1].y - 24) > 0.01) failures.push(`shuffle/${sample.size}: interrupt the rear curve evenly around its crossing`)
        }
        line.remove()
      }
      if (sample.name === 'sliders') {
        document.body.appendChild(line)
        const [rail, ...frames] = line.querySelectorAll('path')
        if (line.children.length !== 3 || frames.length !== 2 || frames.some((frame) => frame.getAttribute('fill') !== 'currentColor' || frame.getAttribute('stroke') !== 'none')) {
          failures.push(`sliders/${sample.size}: B+ requires two light compound frames, not vertical pills`)
        } else {
          for (const [i, frame] of frames.entries()) {
            // 第 6 组 SL2：两只拨片各向中间挪 1.25，短边轨道 1.85 → 3.1。
            const [cx, cy] = i === 0 ? [14, 7] : [10, 17]
            const box = frame.getBBox()
            // B+ 选定的宽内洞。
            const hole = { x: cx - 2.6, y: cy - 1.6, width: 5.2, height: 3.3 }
            const counter = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
            for (const [name, value] of Object.entries({ ...hole, rx: 0.8 })) counter.setAttribute(name, value)
            line.appendChild(counter)
            if (Math.abs(box.width - 9) > 0.01 || Math.abs(box.height - 6.4) > 0.01 || Math.abs(box.x + box.width / 2 - cx) > 0.01 || Math.abs(box.y + box.height / 2 - cy) > 0.01) failures.push(`sliders/${sample.size}: retain B+'s horizontal envelope and unchanged handle centers`)
            // Wrong winding fills the hole; old rail endpoints protrude into it at 24px.
            for (let x = hole.x + 0.1; x < hole.x + hole.width; x += 0.2) {
              for (let y = hole.y + 0.1; y < hole.y + hole.height; y += 0.2) {
                const point = new DOMPoint(x, y)
                if (counter.isPointInFill(point) && (frame.isPointInFill(point) || rail.isPointInStroke(point))) failures.push(`sliders/${sample.size}: keep the counter transparent and clear of rail stubs`)
              }
            }
            for (const x of [box.x + 0.1, box.x + box.width - 0.1]) {
              const contact = new DOMPoint(x, cy)
              if (!frame.isPointInFill(contact) || !rail.isPointInStroke(contact)) failures.push(`sliders/${sample.size}: rails must meet the frame, not detach`)
            }
            for (const [x, y] of [[cx, cy - 2.8], [cx, cy + 2.8], [cx - 4, cy], [cx + 4, cy]]) {
              if (!frame.isPointInFill(new DOMPoint(x, y))) failures.push(`sliders/${sample.size}: preserve all four light frame edges`)
            }
          }
        }
        line.remove()
      }
      if (sample.name === 'headphones') {
        // 全套合一 H2「内倾空心」（Owner 2026-11-03）：一条开口头梁 + 两只同一支笔的空心耳罩，耳罩向里倾，头梁落进耳罩外侧。
        document.body.appendChild(line)
        const [band, ...cups] = line.querySelectorAll('path')
        if (line.children.length !== 3 || cups.length !== 2 || [band, ...cups].some((p) => p.hasAttribute('fill') || p.hasAttribute('stroke-width'))) {
          failures.push(`headphones/${sample.size}: H2 has one band and two hollow cups drawn with the shared pen`)
        } else {
          if (/[zZ]/.test(band.getAttribute('d'))) failures.push(`headphones/${sample.size}: band stays open`)
          if (cups.some((cup) => !/[zZ]\s*$/.test(cup.getAttribute('d')))) failures.push(`headphones/${sample.size}: each cup is a closed outline`)
          const xs = Array.from({ length: 481 }, (_, i) => i / 20)
          const centerAt = (cup, y) => {
            const inside = xs.filter((x) => cup.isPointInFill(new DOMPoint(x, y)))
            return (Math.min(...inside) + Math.max(...inside)) / 2
          }
          for (const [i, cup] of cups.entries()) {
            const shift = (centerAt(cup, 19) - centerAt(cup, 15)) * (i === 0 ? 1 : -1)
            if (shift < 0.4 || shift > 1.0) failures.push(`headphones/${sample.size}: both cups lean inward gently (${shift})`)
            const end = band.getPointAtLength(i === 0 ? 0 : band.getTotalLength())
            if (!cup.isPointInStroke(end)) failures.push(`headphones/${sample.size}: band must land on the cup's outer side`)
          }
          for (let i = 0; i <= 100; i++) {
            for (const [left, right, reverse] of [[band, band, true], [cups[0], cups[1], false]]) {
              const a = left.getPointAtLength(left.getTotalLength() * i / 100)
              const b = right.getPointAtLength(right.getTotalLength() * (reverse ? 1 - i / 100 : i / 100))
              if (Math.abs(a.x + b.x - 24) > 0.02 || Math.abs(a.y - b.y) > 0.02) failures.push(`headphones/${sample.size}: preserve frontal mirror symmetry`)
            }
          }
        }
        line.remove()
      }
      if (sample.name === 'alert-triangle') {
        // 全套合一 ③：三角闭合，感叹号整体收在三角里，点与「信息」同为实心点。
        const [outline, bar] = line.querySelectorAll('path')
        if (line.children.length !== 3 || !/[zZ]\s*$/.test(outline?.getAttribute('d') ?? '') || (outline.getAttribute('d').match(/[mM]/g) ?? []).length !== 1 || !bar) failures.push(`alert-triangle/${sample.size}: closed triangle, one bar and one dot`)
      }
      if (sample.name === 'trash') {
        document.body.appendChild(line)
        const paths = line.querySelectorAll('path')
        if (paths.length !== 3) failures.push(`trash/${sample.size}: retain only lid, handle and open bucket`)
        const lid = paths[0]
        const body = paths[2]
        const middle = lid.getPointAtLength(lid.getTotalLength() / 2)
        for (const distance of [0, lid.getTotalLength()]) {
          const drop = lid.getPointAtLength(distance).y - middle.y
          if (drop < 0.2 || drop > 0.5) failures.push(`trash/${sample.size}: lid must have shallow downward ends, not a flat bar or hooks`)
        }
        const box = body.getBBox()
        const bottom = Array.from({ length: 801 }, (_, i) => body.getPointAtLength(body.getTotalLength() * i / 800))
          .filter((point) => Math.abs(point.y - box.y - box.height) < 0.005)
        const flatWidth = Math.max(...bottom.map((point) => point.x)) - Math.min(...bottom.map((point) => point.x))
        if (flatWidth < 5.5) failures.push(`trash/${sample.size}: retain the longer flat base, not the old broad bottom curves`)
        const background = parse(sample.fill).querySelector('g[fill-opacity="0.16"] path')
        if (background?.getAttribute('d') !== `${body.getAttribute('d')}Z`) failures.push(`trash/${sample.size}: fill must close the same bucket contour, not retain the old bottom`)
        line.remove()
      }
      if (sample.name === 'eye') {
        document.body.appendChild(line)
        const outline = line.querySelector('path')
        const pupil = line.querySelector('circle')
        const box = outline.getBBox()
        const lowerLift = (12 - box.y) - (box.y + box.height - 12)
        // Selected A is about 1.43:1 including ink; merely lifting the old bottom leaves it too tall.
        const inkRatio = (box.width + sample.stroke) / (box.height + sample.stroke)
        if (lowerLift < 0.6 || lowerLift > 1 || inkRatio < 1.4 || inkRatio > 1.47) failures.push(`eye/${sample.size}: retain A's wide outline, full upper lid and shallower lower lid`)
        if (line.children.length !== 2 || pupil.getAttribute('cx') !== '12' || pupil.getAttribute('cy') !== '12' || pupil.getAttribute('r') !== '2.645') failures.push(`eye/${sample.size}: retain one outline and the unchanged centered pupil`)
        line.remove()
      }
      if (sample.name === 'printer') {
        document.body.appendChild(line)
        // P2「上下对称三段」：上进纸、机身、下出纸，全同一支笔；淡底只给机身。
        const [input, body, output] = line.querySelectorAll('path')
        if (line.children.length !== 3 || !output) {
          failures.push(`printer/${sample.size}: P2 keeps input tray, housing and output tray only`)
        } else {
          if ([input, body, output].some((path) => getComputedStyle(path).strokeWidth !== `${sample.stroke}px`)) failures.push(`printer/${sample.size}: same pen for paper and housing`)
          const top = input.getBBox()
          const bottom = output.getBBox()
          if (Math.abs(top.width - bottom.width) > 0.01 || Math.abs(top.x - bottom.x) > 0.01) failures.push(`printer/${sample.size}: input and output trays stay symmetric`)
          if (parse(sample.fill).querySelector('g path')?.getAttribute('d') !== body.getAttribute('d')) failures.push(`printer/${sample.size}: fill must shade the housing only`)
        }
        line.remove()
      }
      if (sample.name === 'eye-off') {
        document.body.appendChild(line)
        const paths = [...line.querySelectorAll('path')]
        if (line.children.length !== 3 || paths.length !== 3 || line.querySelector('circle')) {
          failures.push(`eye-off/${sample.size}: B requires two open eyelid arcs and one slash, without a pupil`)
        } else {
          const arcs = paths.slice(0, 2)
          const slash = paths[2]
          const start = slash.getPointAtLength(0)
          const end = slash.getPointAtLength(slash.getTotalLength())
          if (Math.abs(start.x - start.y) > 0.01 || Math.abs(end.x - end.y) > 0.01 || start.x < 4.7 || start.x > 4.9 || end.x < 19.1 || end.x > 19.3) failures.push(`eye-off/${sample.size}: retain the centered continuous 45-degree slash`)
          if (line.getAttribute('stroke-linecap') !== 'round') failures.push(`eye-off/${sample.size}: exposed endpoints must be round`)
          for (const arc of arcs) {
            if (/[zZ]/.test(arc.getAttribute('d'))) failures.push(`eye-off/${sample.size}: do not reconnect the eyelid behind the slash`)
            const points = Array.from({ length: 201 }, (_, i) => arc.getPointAtLength(arc.getTotalLength() * i / 200))
            const gap = Math.min(...points.map((p) => Math.abs(p.x - p.y) / Math.SQRT2)) - sample.stroke
            // 全套合一第二轮 E1：B 的 1.15 紧缝特例取消，2.25 档回到 G4 ≥ 1.5；上限防止两瓣被削得过短。
            if (gap < 1.48 || gap > 1.75 + displayRelief(sample.stroke)) failures.push(`eye-off/${sample.size}: lobes clear the slash by the G4 floor, not crowded or over-trimmed (${gap})`)
          }
          const boxes = arcs.map((arc) => arc.getBBox())
          const top = Math.min(...boxes.map((box) => box.y))
          const bottom = Math.max(...boxes.map((box) => box.y + box.height))
          // E1：与预览同一只眼眶（上 5.266、下 17.916）。
          if (Math.abs(top - 5.266) > 0.02 || Math.abs(bottom - 17.916) > 0.02) failures.push(`eye-off/${sample.size}: share the preview eye's profile`)
          const backgrounds = [...parse(sample.fill).querySelectorAll('g path')]
          if (backgrounds.length !== 2 || backgrounds.some((path, i) => path.getAttribute('d').replace(/\s/g, '') !== `${arcs[i].getAttribute('d').replace(/\s/g, '')}Z`)) failures.push(`eye-off/${sample.size}: fill must close each visible lobe separately and preserve the diagonal clearance`)
        }
        line.remove()
      }
      if (sample.name === 'bell' || sample.name === 'bell-off') {
        document.body.appendChild(line)
        // 第 5 组 ②「下摆外撇」：铃身两侧最后一段外撇落到铃口，不回到直落的拱门。
        const body = line.querySelector('path')
        const d = body.getAttribute('d')
        if (!/^M\s*4\.248\s+16\.514\s*C/.test(d)) failures.push(`${sample.name}/${sample.size}: bell body must start with the flared lower-left curve on the rim`)
        if (sample.name === 'bell-off') {
          // B3「斜杠下移」：45° 斜杠与隐藏同长，左下平移避开右下角；后面的铃在交叉处断开，缝 ≥ 1.5（2.75 审计档按线宽差放宽，同复制）。
          const paths = [...line.querySelectorAll('path')]
          const slash = paths[paths.length - 1]
          const start = slash.getPointAtLength(0)
          const end = slash.getPointAtLength(slash.getTotalLength())
          if (Math.abs(start.y - start.x - 3.6) > 0.01 || Math.abs(end.y - end.x - 3.6) > 0.01 || Math.abs(end.x - start.x - 14.43) > 0.02) failures.push(`bell-off/${sample.size}: retain B3's shifted 45-degree slash`)
          let gap = Infinity
          for (const path of paths.slice(0, -1)) {
            const n = 200
            for (let i = 0; i <= n; i++) {
              const p = path.getPointAtLength(path.getTotalLength() * i / n)
              gap = Math.min(gap, Math.abs(p.x - p.y + 3.6) / Math.SQRT2 - sample.stroke)
            }
          }
          if (gap < 1.5 - (sample.stroke - 2.25) - 0.02) failures.push(`bell-off/${sample.size}: G9 — the bell must break where the slash crosses (${gap})`)
          const lastBack = paths[paths.length - 2]
          if (!lastBack || Math.abs(lastBack.getBBox().x + lastBack.getBBox().width - 20.892) > 0.01) failures.push(`bell-off/${sample.size}: keep the bell's lower-right corner and rim tip`)
        }
        line.remove()
      }
      if (sample.name === 'close-circle') {
        document.body.appendChild(line)
        // 第 5 组 ①：叉离圈与「已通过」的勾同缝（约 2.47），不回到小一号的叉。
        const box = line.querySelector('path').getBBox()
        if (Math.abs(box.x - 8.8) > 0.01 || Math.abs(box.width - 6.4) > 0.01) failures.push(`close-circle/${sample.size}: retain ① enlarged cross`)
        line.remove()
      }
      // 查词 2026-12-22 起是「在书里查」（Owner 选，BUB-598）：摊开的书 + 右下小放大镜；不共用搜索的镜，书在镜前断开留缝（G9）。
      if (sample.name === 'dictionary-lookup') {
        document.body.appendChild(line)
        const lens = line.querySelector('circle')
        const strokes = [...line.querySelectorAll('path')]
        if (!lens || strokes.length !== 4) failures.push(`dictionary-lookup/${sample.size}: open book (3 strokes) + lens + handle`)
        else {
          let gap = Infinity
          for (const path of strokes.slice(0, 3)) for (let i = 0; i <= 200; i++) {
            const p = path.getPointAtLength(path.getTotalLength() * i / 200)
            gap = Math.min(gap, Math.hypot(p.x - +lens.getAttribute('cx'), p.y - +lens.getAttribute('cy')) - +lens.getAttribute('r') - sample.stroke)
          }
          if (gap < 1.5 - (sample.stroke - 2.25) - 0.02) failures.push(`dictionary-lookup/${sample.size}: G9 — the book must break before the lens (${gap})`)
        }
        line.remove()
      }
      if (['search', 'zoom-in', 'zoom-out', 'reading-analysis'].includes(sample.name)) {
        // 第 6 组：搜索、放大、缩小、阅读解析是同一只镜（G2 收 0.99 后），镜内符号不另设线宽。
        const lens = parse(sample.line).querySelector('circle')
        if (!lens || Math.abs(+lens.getAttribute('cx') - 11.089) > 0.01 || Math.abs(+lens.getAttribute('cy') - 11.089) > 0.01 || Math.abs(+lens.getAttribute('r') - 8.613) > 0.01) failures.push(`${sample.name}/${sample.size}: share the search lens (11.089, r 8.613)`)
        if (/data-stroke-small/.test(sample.line) || parse(sample.line).querySelectorAll('[stroke-width]').length) failures.push(`${sample.name}/${sample.size}: one pen — no local stroke widths inside the lens`)
        if (sample.name === 'reading-analysis' && parse(sample.line).querySelectorAll('path').length !== 2) failures.push(`reading-analysis/${sample.size}: R3 is lens + handle + two text lines, no paper`)
      }
      if (sample.name === 'paper-lined') {
        // 语义第三轮 ① L2（Owner 2026-11-03）：卷家族纸身 + 卷角 + 贴纸边的格线，G2 同纸家族 ×0.972。
        // 2026-11-17 Owner 嫌三条线密，定去掉最短那条，剩两条拉开。
        const svgEl = parse(sample.line)
        const paths = [...svgEl.querySelectorAll('path')]
        const lines = paths[2]?.getAttribute('d') ?? ''
        if (paths.length !== 3 || svgEl.querySelectorAll('[stroke-width], [data-stroke-small], [fill="currentColor"]').length || (lines.match(/M/g) ?? []).length !== 2) failures.push(`paper-lined/${sample.size}: paper, curl and two ruled lines in one pen`)
        else if (!paths[0].getAttribute('d').startsWith('M7.383 3.009 H16.617 Q19.776 3.009 19.776 6.168 V14.819 C')) failures.push(`paper-lined/${sample.size}: share the paper body`)
      }
      if (sample.name === 'word-bubble') {
        // 语义第三轮 ② B2+（Owner 2026-11-03）：一只闭合圆气泡，不用夹板、不加勾。2026-11-17 Owner 定全套去掉实心 A，气泡里不再放字母。
        const svgEl = parse(sample.line)
        const paths = [...svgEl.querySelectorAll('path')]
        const letter = paths.find((path) => path.getAttribute('fill') === 'currentColor')
        if (paths.length !== 1 || letter || !/[zZ]\s*$/.test(paths[0].getAttribute('d')) || (paths[0].getAttribute('d').match(/[mM]/g) ?? []).length !== 1 || svgEl.querySelectorAll('[stroke-width], [data-stroke-small]').length) failures.push(`word-bubble/${sample.size}: one closed bubble, no letter`)
      }
      if (sample.name === 'link') {
        // 第 6 组 G4：两段内钩沿原方向收 0.5，与对面链环留缝。
        const ends = [...parse(sample.line).querySelectorAll('path')].map((path) => path.getAttribute('d').trim().split(/\s+/).slice(-2).join(' '))
        if (ends.join('|') !== 'L11.204 5.116|L12.796 18.884') failures.push(`link/${sample.size}: retain the shortened inner hooks (${ends})`)
      }
      if (sample.name === 'log-out') {
        // 第 6 组 L1：门沿透视往回收 40%，上沿门角落在 y 3.075。
        const door = parse(sample.line).querySelector('path').getAttribute('d')
        if (!/C13\.195 3\.495 11\.835 3\.355 9\.114 3\.075/.test(door)) failures.push(`log-out/${sample.size}: retain L1's softened door perspective`)
      }
      if (sample.name === 'maximize' || sample.name === 'minimize') {
        // 第 7 组：框按 G2 收 0.885；框内箭头同一支笔，离框角、两支之间守 G4 1.5（2.75 审计档按线宽差放宽）。
        const svgEl = parse(sample.line)
        const paths = [...svgEl.querySelectorAll('path')]
        if (paths.length !== 3 || svgEl.querySelectorAll('[stroke-width], [data-stroke-small]').length || !paths[0].getAttribute('d').startsWith('M3.504 12')) failures.push(`${sample.name}/${sample.size}: G2 frame and one pen inside`)
        else {
          document.body.appendChild(svgEl)
          const pts = paths.map((path) => Array.from({ length: 400 }, (_, i) => path.getPointAtLength(path.getTotalLength() * i / 399)))
          const near = (a, b) => { let m = Infinity; for (const p of a) for (const q of b) m = Math.min(m, Math.hypot(p.x - q.x, p.y - q.y)); return m }
          const gap = Math.min(near(pts[0], pts[1]), near(pts[0], pts[2]), near(pts[1], pts[2])) - sample.stroke
          if (gap < 1.5 - Math.max(0, sample.stroke - 2.25) - 0.02) failures.push(`${sample.name}/${sample.size}: G4 — inner arrows crowd the frame or each other (${gap})`)
          svgEl.remove()
        }
      }
      if (sample.name === 'arrow-left-right' && !sample.line.includes('M8.25 7.25 L3.5 12 L8.25 16.75 M15.75 7.25 L20.5 12 L15.75 16.75')) failures.push(`arrow-left-right/${sample.size}: ① wings 4.75`)
      if (sample.name === 'corner-down-right' && !sample.line.includes('M8.75 15.125L4.5 10.875L8.75 6.625')) failures.push(`corner-down-right/${sample.size}: ② centred reply arrow`)
      // 第 8 组：人物按参考图重画——闭合圆顶身体 + 平底；添加 / 已批改 / 班级共用同一个前排人物。
      if (['user', 'users', 'user-plus', 'user-check'].includes(sample.name) && !/A1\.1 1\.1 0 0 0 [\d.]+ 19\.4V18\.2/.test(sample.line.replace(/\s+/g, ' '))) failures.push(`${sample.name}/${sample.size}: closed flat-based body`)
      if (['users', 'user-plus', 'user-check'].includes(sample.name) && !sample.line.includes('M4.1 20.5H13.1')) failures.push(`${sample.name}/${sample.size}: shared front person`)
      // 第 9 组：听写清单同一支笔、方框 6.25；配色按 G2 放大 1.05 摆正。
      if (sample.name === 'list-checks' && (/stroke-width=|data-stroke-small/.test(sample.line.replace(/^<svg[^>]*>/, '')) || (sample.line.match(/width="6.25" height="6.25"/g) ?? []).length !== 2)) failures.push(`list-checks/${sample.size}: one pen, 6.25 boxes`)
      if (sample.name === 'palette' && !sample.line.includes('M10.628 4.262 C')) failures.push(`palette/${sample.size}: G2 ×1.05 about the ink centre`)
      // 第 10 组之后全套同一支笔：任何字形内部都不再有局部线宽或嵌套变换。
      if (/stroke-width=|<g /.test(sample.line.replace(/^<svg[^>]*>/, ''))) failures.push(`${sample.name}/${sample.size}: one pen — no local stroke widths or nested transforms`)
      if (sample.name === 'key' && !sample.line.includes('M10.45 13.55 L20 4')) failures.push(`key/${sample.size}: ① diagonal key`)
      if (sample.name === 'sparkles' && !sample.line.includes('M18.75 3 V6.5 M17 4.75 H20.5')) failures.push(`sparkles/${sample.size}: ② small twinkle`)
      if (sample.name === 'presentation' && /fill="currentColor"/.test(sample.line)) failures.push(`presentation/${sample.size}: ③ outlined head`)
      if (sample.name === 'move' && /<g/.test(sample.line.replace(/^<svg[^>]*>/, ''))) failures.push(`move/${sample.size}: translations baked into coordinates`)
      if (sample.name === 'scissors') {
        // 第 6 组 B：H4.2 骨架，刀刃是沿刃脊的一笔（不再是实心叶子），刃尖再长 1；旋转已写进坐标。
        const svgEl = parse(sample.line)
        const paths = [...svgEl.querySelectorAll('path')]
        if (paths.length !== 6 || svgEl.querySelector('g[transform], [fill="currentColor"]')) failures.push(`scissors/${sample.size}: B — two rings, two shanks, two stroked blades; no solid blades or transforms`)
        else {
          const tips = paths.slice(4).map((path) => path.getPointAtLength(path.getTotalLength()))
          if (tips.some((tip) => Math.abs(tip.y - 3.568) > 0.01) || Math.abs(tips[0].x + tips[1].x - 23.726) > 0.01) failures.push(`scissors/${sample.size}: retain B's longer, mirrored blade tips`)
        }
      }
    }
    return failures
  }, { samples, SOLID })
  assert.deepEqual(failures, [])
  console.log(`PASS ${files.length} components × 7 sizes × line/fill: geometry, semantic dots, stroke boundary`)

  // 反白图的边距、白缝、白洞（selected.md 第 3 节）：边距 1.25，块与块之间的缝 1.5，挖空的字和洞 1.9。
  const drawn = Object.fromEntries(Object.entries({ ...all, ...passage }).filter(([, icon]) => icon.solid).map(([name, icon]) => [name, icon.solid]))
  assert.deepEqual(Object.keys(drawn).sort(), SOLID, 'every solid drawing is registered, and every registered icon has one')
  await writeFile(join(temp, 'solids.json'), JSON.stringify(drawn))
  spawnSync(process.execPath, [join(root, 'design/icon-system-2026-09-15/measure-craft.mjs'), '--candidates', join(temp, 'solids.json'), '--out', join(temp, 'solids-out.json')], { stdio: 'pipe' })
  const measured = JSON.parse(await readFile(join(temp, 'solids-out.json'), 'utf8'))
  const solids = Array.isArray(measured) ? measured : measured.icons
  assert.equal(solids.length, SOLID.length)
  for (const icon of solids) {
    assert.ok(icon.ink.margin >= 1.25, `${icon.name} solid: margin ${icon.ink.margin}`)
    assert.ok(icon.gap === null || icon.gap >= 1.5, `${icon.name} solid: seam ${icon.gap}`)
    assert.ok(icon.holes.every((hole) => hole.width >= 1.9), `${icon.name} solid: hole ${icon.holes.map((hole) => hole.width)}`)
  }
  // 原地反白（selected.md 第 3 节）：和线条版叠着看，选中时不许有东西长到外形外面，也不许在没有线的地方多出一道缝。
  const jumps = await page.evaluate(async (pairs) => {
    const size = 120
    const unit = size / 24
    const inkOf = async (markup) => {
      const inner = markup.replace(/class="(?:dot|joint)"/g, 'fill="#000" stroke="none"').replaceAll('currentColor', '#000')
      const image = new Image()
      image.src = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="#000" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`)}`
      await image.decode()
      const context = Object.assign(document.createElement('canvas'), { width: size, height: size }).getContext('2d')
      context.drawImage(image, 0, 0)
      const data = context.getImageData(0, 0, size, size).data
      return Uint8Array.from({ length: size * size }, (_, at) => Number(data[at * 4 + 3] > 127))
    }
    // 从角上灌进来的白是外面，剩下的是外形。
    const shapeOf = (ink) => {
      const shape = new Uint8Array(ink.length).fill(1)
      const queue = [0]
      while (queue.length) {
        const at = queue.pop()
        if (!shape[at] || ink[at]) continue
        shape[at] = 0
        if (at % size) queue.push(at - 1)
        if (at % size < size - 1) queue.push(at + 1)
        if (at >= size) queue.push(at - size)
        if (at < size * (size - 1)) queue.push(at + size)
      }
      return shape
    }
    const near = (map, at, reach) => {
      const [x, y] = [at % size, Math.floor(at / size)]
      for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) {
        if (dx * dx + dy * dy <= reach * reach && map[(y + dy) * size + x + dx]) return true
      }
      return false
    }
    const found = {}
    // 讲评的黑板在人那一侧是敞开的，荧光笔的笔杆伸到画面外、上端是敞开的，量外形前先替它们合上。
    const closing = { presentation: '<path d="M12.5 3.5V15H17.25"/>', 'sentence-analysis': '<path d="M11.95 3.05L18.95 10.05"/>' }
    for (const [name, lineMarkup, solidMarkup] of pairs) {
      const [line, solid] = [await inkOf(lineMarkup), await inkOf(solidMarkup)]
      const shape = shapeOf(closing[name] ? await inkOf(lineMarkup + closing[name]) : line)
      let [grown, gap] = [0, 0]
      for (let at = 0; at < line.length; at++) {
        if (solid[at] && !shape[at] && !near(shape, at, Math.round(unit * 0.9))) grown++
        if (!solid[at] && shape[at] && !near(line, at, Math.round(unit))) gap++
      }
      // 四边的位置：少画一整块（黑板、书身）时，上面两项量不到，这里会差出来。
      const edges = (ink) => {
        const at = [...ink.keys()].filter((index) => ink[index])
        const [xs, ys] = [at.map((index) => index % size), at.map((index) => Math.floor(index / size))]
        return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
      }
      const other = edges(solid)
      const shift = Math.max(...edges(line).map((edge, side) => Math.abs(edge - other[side])))
      found[name] = [grown / unit ** 2, gap / unit ** 2, shift / unit].map((value) => Number(value.toFixed(2)))
    }
    return found
  }, SOLID.map((name) => [name, { ...all, ...passage }[name].line, drawn[name]]))
  for (const [name, [grown, gap, shift]] of Object.entries(jumps)) {
    assert.ok(shift <= 1.2, `${name} solid: an edge sits ${shift} units away from the line drawing`)
    assert.ok(grown <= 0.5, `${name} solid: ${grown} square units grow outside the line drawing`)
    // 獭獭的两腮、讲评那只手四周的白边本来就要留；给的是量出来的上限，少画一块照样红。
    const allowed = { 'otter-dictionary': 13, presentation: 12 }[name] ?? 1
    assert.ok(gap <= allowed, `${name} solid: ${gap} square units of new gap where the line drawing has no line`)
  }
  // 会换成 fill 的地方，用到的图标都得有反白图；播放键不是选中态，除外。
  for (const file of (await readdir(join(root, 'app/src'), { recursive: true })).filter((name) => name.endsWith('.tsx') && !name.startsWith('icons/'))) {
    // 下载键的动效外壳：里面画的是哪一枚看 icon="paper"。
    const source = (await readFile(join(root, 'app/src', file), 'utf8')).replace(/<DownloadFeedbackIcon(?=[^<>]*\bicon="paper")/g, '<PaperDownload').replaceAll('<DownloadFeedbackIcon', '<Download')
    const names = [...source.matchAll(/<([A-Z]\w+)[^<>]*\bvariant=(?:"fill"|\{[^}]*'fill')/g)].map((match) => match[1])
    if (source.includes('<BottomTabs')) names.push(...[...source.matchAll(/\bicon: ([A-Z]\w+)/g)].map((match) => match[1]))
    for (const name of names.filter((name) => !['PlaybackIcon', 'Icon'].includes(name))) {
      const key = name.replace(/[A-Z]/g, (letter, index) => `${index ? '-' : ''}${letter.toLowerCase()}`)
      assert.ok(SOLID.includes(key), `${file}: ${name} shows a selected state but has no solid drawing (design/icon-system-v2-2026-11-02/selected.md)`)
    }
  }
  console.log(`PASS ${SOLID.length} solid drawings: registered, margin, seams, holes, in place over the line drawing, and every selected icon in the app has one`)

  // The repaired extended glyphs must not regress at the thicker runtime tier.
  const repaired = new Set(['move', 'maximize', 'minimize', 'sort', 'alert-triangle', 'help-circle', 'share', 'document', 'calendar', 'user-plus', 'users', 'user-check', 'underline', 'palette', 'headphones', 'list-ordered', 'bookmark', 'crop'])
  for (const stroke of [2.25, 2.75]) {
    const out = join(temp, `${stroke}.json`)
    execFileSync(process.execPath, [join(root, 'design/icon-system-2026-09-15/measure-craft.mjs'), '--stroke', String(stroke), '--out', out], { stdio: 'pipe' })
    const { icons } = JSON.parse(await readFile(out, 'utf8'))
    assert.deepEqual(icons.map((icon) => `${icon.name}.tsx`).sort(), files.slice().sort(), 'measure every effective generated glyph exactly once')
    assert.equal(icons.filter((icon) => icon.group === 'extended').length, 58)
    for (const icon of icons) {
      assert.equal(icon.stroke, stroke)
      // Copy is the G9 exemplar: the rear sheet stays open in front of the front sheet. The 1.5 floor holds at the
      // 2.25 small tier; the legacy 2.75 audit tier is thicker than any runtime stroke (20px+ renders 2 / 1.75 / 1.5).
      if (icon.name === 'copy') assert.ok(icon.gap !== null && icon.gap >= 1.5 - (stroke - 2.25), `copy/${stroke}: rear sheet crowds the front sheet (${icon.gap})`)
      if (icon.name === 'pencil') {
        const holes = icon.holes.filter((hole) => hole.area > 1)
        assert.equal(holes.length, 2, `pencil/${stroke}: retain the cap and barrel, no extra nib compartment`)
        assert.ok(holes.every((hole) => hole.width >= 2.25), `pencil/${stroke}: short tail closed its counter`)
      }
      // The reference's lower profile retains the R4 hard floor, not the larger 2.25 target.
      if (icon.name === 'eye') assert.ok(icon.gap !== null && icon.gap >= 1.5, `eye/${stroke}: lower lid crowded the pupil`)
      if (icon.name === 'play') {
        assert.equal(icon.holes.length, 1, `play/${stroke}: retain one open counter inside the closed triangle`)
        assert.ok(icon.holes[0].width >= 10, `play/${stroke}: do not crowd the counter while tightening the nose`)
      }
      if (icon.name === 'pause') {
        assert.equal(icon.holes.length, 2, `pause/${stroke}: keep a counter inside each bar`)
        // 第 4 组 B 收窄了柱子（与播放同高）：运行时最粗 2.25 档内洞约 3.0；2.75 审计档按线宽差放宽，同复制。
        assert.ok(icon.holes.every((hole) => hole.width >= 2.75 - (stroke - 2.25)), `pause/${stroke}: slimmer bars must not close the counters`)
      }
      if (icon.name === 'volume') {
        assert.ok(icon.gap !== null && icon.gap >= 1.5, `volume/${stroke}: keep the sound arc separate`)
        assert.equal(icon.holes.length, 1, `volume/${stroke}: only the speaker encloses a counter`)
        assert.ok(icon.holes[0].width >= 7, `volume/${stroke}: preserve the speaker's open interior`)
      }
      if (icon.name === 'sliders') {
        assert.equal(icon.holes.length, 2, `sliders/${stroke}: measure compound counters together, not as separately filled subpaths`)
        assert.ok(icon.holes.every((hole) => hole.width >= 3.2), `sliders/${stroke}: preserve the wide horizontal counters in both tiers`)
        assert.ok(icon.gap >= 3.5, `sliders/${stroke}: preserve the whitespace between rails and handles`)
      }
      if (icon.name === 'printer') {
        // P2 (Owner 2026-11-02): tray, housing and paper are three connected parts at the same pen weight.
        assert.equal(icon.gap, null, `printer/${stroke}: all three shapes must connect`)
        assert.equal(icon.holes.length, 3, `printer/${stroke}: keep the tray, housing and paper counters`)
        if (stroke === 2.25) assert.ok(icon.holes.every((hole) => hole.width >= 2.25), `printer/${stroke}: a counter closed up`)
      }
      if (!repaired.has(icon.name)) continue
      // 第 7 组：全屏 / 退出全屏的框内箭头改为同一支笔，2.75 审计档按线宽差放宽（同复制、关闭通知）。
      // 第 8 组：人物（参考图版）头与身体中心距 3.75，同样只在 2.75 审计档按线宽差放宽。
      // 配色的三颗颜料放大到 1.7（Owner 2026-12-28）：运行时最粗的 2.25 档缝仍过 1.5，2.75 审计档同样放宽。
      // 全套合一 ③：警告三角闭合后感叹号在三角内，2.25 档最小缝 1.53；2.75 审计档同样按线宽差放宽。
      const gapFloor = ['maximize', 'minimize', 'user', 'users', 'user-plus', 'user-check', 'alert-triangle', 'palette'].includes(icon.name) ? 1.5 - Math.max(0, stroke - 2.25) - 0.02 : 1.5
      assert.ok(icon.gap === null || icon.gap >= gapFloor, `${icon.name}/${stroke}: gap ${icon.gap}`)
      assert.ok(icon.holes.filter((hole) => hole.area > 1).every((hole) => hole.width >= 2.25), `${icon.name}/${stroke}: narrow hole`)
    }
    console.log(`PASS ${icons.length} unique measurements at stroke ${stroke}, including 58 extended; 18 repaired glyphs meet gap/hole floors`)
    console.log(`PASS copy in size tier ${stroke}: shared stroke tier and G9 gap preserved`)
  }
} finally {
  await browser?.close()
  await vite.close()
  await rm(temp, { recursive: true, force: true })
}
