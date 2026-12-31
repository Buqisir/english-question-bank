import { sourceMarksAttr } from './sourceMarks.mjs'

// 一个构件里几段文字连成一句时的分隔，例如「Retail (零售): 3% / Packaging: 5%」。
export const FIGURE_PARAGRAPH_JOIN = ' / '
// stack 写成这个词：整张图不拆，手机上也按原位置缩小。
export const FIGURE_WHOLE = 'whole'

// 图形块画成什么样只在这里定一次：卷面（React）和打印（HTML 字符串）都从这棵树来。
// 节点 = { tag, attrs, style, children }，只用两边都认的属性名。
// 屏幕比打印多三样：构件编号（给高亮和引线用）、小图的描边高亮层、手机上下排用的连线。

const node = (tag, attrs = {}, children = [], style) => ({ tag, attrs, children, ...(style ? { style } : {}) })
const round = value => String(Math.round(value * 1000) / 1000)
const linePath = points => points.map(([x, y], index) => `${index ? 'L' : 'M'}${round(x)} ${round(y)}`).join('')
const outlinePath = points => `${linePath(points)}Z`

function arrowHead([fromX, fromY], [x, y], size) {
  const angle = Math.atan2(y - fromY, x - fromX)
  const wing = turn => [x - size * Math.cos(angle + turn), y - size * Math.sin(angle + turn)]
  return outlinePath([[x, y], wing(0.45), wing(-0.45)])
}

function lineNodes(part, fontSize, interactive) {
  const { points, arrow, outline } = part
  const named = interactive && part.label ? { 'data-canonical-figure-region-id': part.id } : {}
  // 粗箭头、空心箭头按原图的外形画；points 和 arrow 只说明从哪到哪。
  if (outline) return node('g', { class: 'figure-block-line', ...named }, [
    node('path', { d: outlinePath(outline) }, [], part.fill ? { fill: part.fill } : undefined),
  ])
  const heads = [
    ...(arrow === 'end' || arrow === 'both' ? [arrowHead(points.at(-2), points.at(-1), fontSize * 0.6)] : []),
    ...(arrow === 'start' || arrow === 'both' ? [arrowHead(points[1], points[0], fontSize * 0.6)] : []),
  ]
  return node('g', { class: 'figure-block-line', ...named }, [
    node('path', { d: linePath(points) }),
    ...heads.map(d => node('path', { class: 'figure-block-arrow', d })),
  ])
}

// 字和底色的对比度（WCAG 的算法）。
function luminance(value) {
  const hex = value.length === 4 ? value.slice(1).replace(/./g, '$&$&') : value.slice(1)
  const [r, g, b] = [0, 2, 4].map(at => parseInt(hex.slice(at, at + 2), 16) / 255)
    .map(part => part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
export function figureContrast(a, b) {
  const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y)
  return (light + 0.05) / (dark + 0.05)
}

const latin = paragraph => {
  const words = paragraph.runs.map(run => run.text).join('')
  return (words.match(/[A-Za-z]/g) ?? []).length > (words.match(/\p{Script=Han}/gu) ?? []).length
}

function paragraphNodes(part) {
  return part.paragraphs.map(paragraph => node('span', {
    class: 'figure-block-paragraph', 'data-figure-paragraph': '', ...(paragraph.indent ? { 'data-indent': '' } : {}),
    ...(latin(paragraph) ? { 'data-latin': '' } : {}),
  }, paragraph.runs.map(run => {
    const marks = sourceMarksAttr(run.marks)
    return node('span', marks ? { 'data-source-marks': marks } : {}, [run.text])
  })))
}

function drawingNode(part, { interactive, idPrefix, imageHref, canvas }) {
  const box = part.kind === 'path' ? part.viewBox : { width: part.crop.w, height: part.crop.h }
  const whole = [[0, 0], [box.width, 0], [box.width, box.height], [0, box.height]]
  // 线条是最上面那种颜色；太长的线稿会分成几层同色的，一起亮。
  const ink = part.kind === 'path' ? part.layers.filter(layer => layer.fill === part.layers.at(-1).fill).map(layer => layer.d).join('') : null
  // 高亮：只有线条自己发亮，再加这一处的外框。平时看不见。
  const highlight = (attrs, outline, clipId) => node('g', attrs, [
    ...(ink ? [
      node('clipPath', { id: clipId }, [node('path', { d: outlinePath(outline) })]),
      node('path', { class: 'figure-block-halo', d: ink }, [], { clipPath: `url(#${clipId})` }),
    ] : []),
  ])
  const areas = interactive ? (part.areas ?? []).flatMap(area => [
    node('path', { class: 'figure-block-area', d: outlinePath(area.outline), 'data-canonical-figure-region-id': area.id }),
    highlight({}, area.outline, `${idPrefix}-${area.id}`),
  ]) : []
  return node('svg', {
    class: 'figure-block-drawing', viewBox: `0 0 ${round(box.width)} ${round(box.height)}`, role: 'img', 'aria-label': part.label,
  }, [
    ...(interactive ? [highlight({ class: 'figure-block-whole' }, whole, `${idPrefix}-${part.id}`)] : []),
    ...(part.kind === 'path'
      ? part.layers.map(layer => node('path', { d: layer.d, fill: layer.fill }))
      : [node('image', { href: imageHref, x: round(-part.crop.x), y: round(-part.crop.y),
        width: round(canvas.width), height: round(canvas.height), preserveAspectRatio: 'none' })]),
    ...areas,
  ])
}

// 交叉斜线花边的底纹：40em 见方，盖得住任何一个框，超出的裁掉。
const WEAVE = Array.from({ length: 160 }, (_, index) => index - 79)
  .map(step => `M${step} 0l80 80M${step + 79} 0l-80 80`).join('')
const crossWeave = () => node('span', { class: 'figure-block-weave', 'aria-hidden': 'true' }, [
  node('svg', { viewBox: '0 0 80 80' }, [node('path', { d: WEAVE })], { strokeWidth: '0.12' }),
])

// 只有一行字的框和椭圆，上下排时裹着字；大框占满一行，左右两边对齐。
const hugs = part => part.kind === 'text' || part.shape === 'ellipse' || (part.paragraphs?.length === 1
  && part.paragraphs[0].runs.map(run => run.text).join('').length <= 32)

// 共用外框的一组（card）不和上下的构件连线，组里自己连。
const members = entry => typeof entry === 'string' ? [entry] : entry.card ? [] : entry.row ?? [entry.part]

/** 手机上下排时，stack 的每一项和它上面那一项怎么连（没有相连的线就是 null）。
 * link：紧挨着，中间一小段线；rail：几个框都和同一个构件用箭头相连，左边共用一条竖线，at 是第几个、last 是不是最后一个。
 * into / out：箭头指向自己（按 own 的先后）/ 指向上面那个构件。lines 是画到了的线的编号。 */
export function figureLinks({ parts, stack }) {
  if (stack === FIGURE_WHOLE) return []
  const lines = parts.filter(part => part.kind === 'line')
  const between = (hub, id) => {
    const found = lines.filter(line => (line.from === hub && line.to === id) || (line.from === id && line.to === hub))
    const points = target => found.some(({ arrow, from, to }) => arrow === 'both'
      || (arrow === 'end' && to === target) || (arrow === 'start' && from === target))
    return found.length ? { into: points(id), out: points(hub), lines: found.map(line => line.id) } : null
  }
  const links = stack.map((entry, index) => {
    const above = index ? members(stack[index - 1]) : []
    // 展开（fan）画的是拉开的两条线，没有箭头。
    const own = above.length === 1 && !entry.fan ? members(entry).map(id => between(above[0], id)) : []
    return own.length && own.every(Boolean)
      ? { kind: 'link', into: own.map(link => link.into), out: own.some(link => link.out), lines: own.flatMap(link => link.lines) } : null
  })
  const arrowed = (hub, entry) => {
    const link = typeof entry === 'string' ? between(hub, entry) : null
    return link && (link.into || link.out) ? link : null
  }
  for (let first = 1; first < stack.length; first += 1) {
    const hub = members(stack[first - 1])
    const run = []
    while (hub.length === 1) {
      const next = stack[first + run.length], link = arrowed(hub[0], next)
      if (!link || (run.length && between(stack[first + run.length - 1], next))) break
      run.push(link)
    }
    if (run.length < 2) continue
    run.forEach((link, at) => {
      links[first + at] = { kind: 'rail', at, last: at === run.length - 1, into: [link.into], out: at === 0 && run.some(each => each.out), lines: link.lines }
    })
    first += run.length - 1
  }
  return links
}

/** 图形块的渲染树。
 * interactive：屏幕上用，带构件编号和高亮层；打印不带。
 * width：打印和屏幕各自的版心宽度写法（CSS 值），由调用处给。 */
export function figureBlockTree(block, { interactive = false, layout = 'wide', idPrefix = 'figure', imageHref = '', width } = {}) {
  const { canvas, fontSize, parts, stack } = block
  const byId = new Map(parts.map(part => [part.id, part]))
  const lines = parts.filter(part => part.kind === 'line')
  // 箭头只在手机上下排时画，别的画面不带这些节点。
  const tips = (...pointing) => layout === 'stacked'
    ? pointing.filter(Boolean).map(way => node('span', { class: 'figure-block-tip', 'data-figure-tip': way, 'aria-hidden': 'true' })) : []
  const pointed = link => layout === 'stacked' && link && (link.out || link.into.some(Boolean)) ? { 'data-figure-pointed': '' } : {}

  const linesNode = drawn => node('svg', {
    class: 'figure-block-lines', viewBox: `0 0 ${round(canvas.width)} ${round(canvas.height)}`, 'aria-hidden': 'true',
  }, drawn.map(line => lineNodes(line, fontSize, interactive)), { strokeWidth: round(fontSize * 0.08) })
  const partNode = (part, link, extra = []) => {
    const { rect } = part
    const drawing = part.kind === 'path' || part.kind === 'image'
    const body = drawing ? drawingNode(part, { interactive, idPrefix, imageHref, canvas })
      : node('span', { class: 'figure-block-words' }, part.paragraphs ? paragraphNodes(part) : [])
    return node('span', {
      class: 'figure-block-part',
      'data-figure-part': part.kind,
      ...(part.kind === 'box' ? { 'data-figure-border': part.border ?? 'single', 'data-figure-shape': part.shape ?? 'rect' } : {}),
      ...(!drawing && ['left', 'right'].includes(part.align) ? { 'data-figure-align': part.align } : {}),
      ...(!drawing && !hugs(part) ? { 'data-figure-full': '' } : {}),
      ...(part.color && figureContrast(part.color, '#fff') < 3 ? { 'data-figure-light-ink': '' } : {}),
      ...(part.rotate ? { 'data-figure-turned': '' } : {}),
      ...(link?.kind === 'link' ? { 'data-figure-joined': '' } : {}),
      ...(link ? pointed(link) : {}),
      ...(link?.kind === 'rail' && layout === 'stacked' ? { 'data-figure-rail': link.at === 0 ? 'first' : link.last ? 'last' : 'middle' } : {}),
      ...(interactive && (part.paragraphs || part.label) ? { 'data-canonical-figure-region-id': part.id } : {}),
    }, [...(part.border === 'cross' ? [crossWeave()] : []), body, ...extra], {
      '--x': `${round(rect.x / canvas.width * 100)}%`,
      '--y': `${round(rect.y / canvas.height * 100)}%`,
      '--w': `${round(rect.w / canvas.width * 100)}%`,
      '--h': `${round(rect.h / canvas.height * 100)}%`,
      ...(part.lineHeight ? { '--leading': String(part.lineHeight) } : {}),
      ...(part.fill ? { '--figure-fill': part.fill } : {}),
      ...(part.color ? { '--figure-ink': part.color } : {}),
      ...(part.size ? { '--figure-size': `${round(part.size / fontSize)}em` } : {}),
      ...(part.rotate ? { '--figure-turn': `${round(part.rotate)}deg` } : {}),
    })
  }

  // 不拆的图没有上下顺序，按 parts 的先后画（线也在里面），先画的在下面。
  const itemsOf = (stack, links = figureLinks({ parts, stack })) => stack.map((entry, index) => {
    if (entry.card) return node('span', { class: 'figure-block-group', 'data-figure-card': entry.shape ?? 'rect' }, itemsOf(entry.card))
    const above = index ? members(stack[index - 1]) : []
    const own = members(entry)
    const link = links[index]
    const wrapper = attrs => node('span', { class: 'figure-block-group', ...attrs }, own.map(id => partNode(byId.get(id), null)))
    if (typeof entry === 'string') return partNode(byId.get(entry), link,
      link ? [...(link.at === 0 && layout === 'stacked' ? [node('span', { class: 'figure-block-elbow', 'aria-hidden': 'true' })] : []), ...tips(link.out && 'up', link.into[0] && (link.kind === 'rail' ? 'right' : 'down'))] : [])
    if (entry.row) {
      const drawing = own.map(id => ['path', 'image'].includes(byId.get(id).kind))
      return node('span', {
        class: 'figure-block-group', 'data-figure-row': '',
        ...(entry.framed ? { 'data-figure-framed': '' } : {}), ...(link ? { 'data-figure-joined': '', ...pointed(link) } : {}),
      }, [...own.map((id, at) => partNode(byId.get(id), null, link ? tips(link.into[at] && 'down') : [])), ...(link ? tips(link.out && 'up') : [])], {
        '--columns': drawing.map(isDrawing => isDrawing && drawing.includes(false) ? '26%' : 'minmax(0, 1fr)').join(' '),
      })
    }
    // 上一排各格之间有空隙，起点往里收一点，正好落在那一格的两个角上。
    const at = above.indexOf(entry.fan), seam = 1.9
    const left = at / above.length * 100 + (at ? seam : 0)
    const right = (at + 1) / above.length * 100 - (at < above.length - 1 ? seam : 0)
    const fan = wrapper({ 'data-figure-fan': '' })
    fan.children.unshift(node('svg', { class: 'figure-block-fan', viewBox: '0 0 100 100', preserveAspectRatio: 'none', 'aria-hidden': 'true' },
      [node('path', { d: `M${round(left)} 0L0 45V100M${round(right)} 0L100 45V100` })]))
    return fan
  })
  const items = stack === FIGURE_WHOLE ? [] : itemsOf(stack)

  return node('div', {
    class: 'figure-block', 'data-figure-layout': layout, ...(stack === FIGURE_WHOLE ? { 'data-figure-whole': '' } : {}),
  }, [
    node('div', { class: 'figure-block-sheet' }, [
      ...(stack === FIGURE_WHOLE ? parts.map(part => part.kind === 'line' ? linesNode([part]) : partNode(part, null))
        : [...(lines.length ? [linesNode(lines)] : []), ...items]),
    ]),
  ], {
    '--ratio': `${round(canvas.width)} / ${round(canvas.height)}`,
    '--type': `${round(fontSize / canvas.width * 100)}cqw`,
    ...(width ? { '--figure-block-width': width } : {}),
  })
}

const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
const cssName = name => name.startsWith('--') ? name : name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)

/** The same tree as an HTML string, for print. */
export function figureBlockHtml(tree) {
  if (typeof tree === 'string') return escape(tree)
  const attrs = Object.entries(tree.attrs).map(([name, value]) => ` ${name}="${escape(value)}"`).join('')
  const style = tree.style ? ` style="${escape(Object.entries(tree.style).map(([name, value]) => `${cssName(name)}:${value}`).join(';'))}"` : ''
  return `<${tree.tag}${attrs}${style}>${tree.children.map(figureBlockHtml).join('')}</${tree.tag}>`
}

/** Every word a block paints, for font subsetting. */
export function figureBlockRuns(block) {
  return block.parts.flatMap(part => (part.paragraphs ?? []).flatMap(paragraph => paragraph.runs))
}
