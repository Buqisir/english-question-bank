import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { all, passage } from '../design/icon-system-2026-09-15/icons-v3.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const outputDir = join(root, 'app/src/icons/generated')
const header = '// Generated file — do not edit. Run `pnpm -C app icons:generate` instead.\n'
const iconSet = { ...all, ...passage }

function pascalCase(key) {
  return key.split('-').map((part) => part[0].toUpperCase() + part.slice(1)).join('')
}

function componentName(key) {
  if (key === 'grid-2x2') return 'Grid2X2'
  return Object.hasOwn(passage, key) ? `Type${pascalCase(key)}` : pascalCase(key)
}

function jsxElements(markup) {
  return markup.replace(/<(path|circle|rect)([^>]*)\/>/g, (_match, tag, rawAttributes) => {
    const attributes = [...rawAttributes.matchAll(/([\w-]+)="([^"]*)"/g)]
    const className = attributes.find(([_, name]) => name === 'class')?.[2]
    const smallStroke = attributes.find(([_, name]) => name === 'data-stroke-small')?.[2]
    const rendered = attributes
      .filter(([_, name]) => name !== 'class' && name !== 'data-stroke-small')
      .map(([_, name, value]) => name === 'stroke-width' && smallStroke !== undefined
        ? `strokeWidth={isSmall ? ${Number(smallStroke)} * inlineScale : ${Number(value)} * displayScale}`
        : `${name === 'fill-opacity' ? 'fillOpacity' : name === 'stroke-width' ? 'strokeWidth' : name === 'fill-rule' ? 'fillRule' : name}="${value}"`)
    if (className === 'dot' || className === 'joint') rendered.push('fill="currentColor"', 'stroke="none"')
    return `<${tag}${rendered.length ? ` ${rendered.join(' ')}` : ''} />`
  })
}

function componentSource(key, icon) {
  const name = componentName(key)
  const line = jsxElements(icon.line)
  // solid: the selected state's own filled drawing (design/icon-system-v2-2026-11-02/selected.md), instead of the 16% tint.
  // Without one, fill only adds a quiet background; it must not remove pupils, punctuation or noteheads.
  const fillLine = icon.solid ? jsxElements(icon.solid) : line
  const fillShape = icon.fillShape ? jsxElements(icon.fillShape) : ''
  const stroke = icon.strokeWidth === undefined ? '' : ` strokeWidth={${icon.strokeWidth}}`
  // Compound glyphs may need size-specific local strokes without changing the paper/body tier.
  const localTiers = /data-stroke-small=/.test(icon.line + (icon.fillShape ?? ''))
  const sizeProp = localTiers ? 'size = 24, ' : ''
  const sizeAttr = localTiers ? ' size={size}' : ''
  const sizeSetup = localTiers ? "  const numericSize = typeof size === 'number' ? size : Number.parseFloat(size)\n  const isSmall = Number.isFinite(numericSize) && numericSize < 24\n  const displayScale = eqbDisplayStrokeScale(size)\n  const inlineScale = eqbInlineStrokeScale(size)\n" : ''
  // 有反白图、又传了 variant 的地方，两张都画出来，用透明度交接（Owner 2026-12-27「淡过去」）。不传 variant 的只画线条，不多背一张图。
  const imports = icon.solid ? 'EqbIcon, EqbIconFace, type EqbIconProps' : 'EqbIcon, type EqbIconProps'
  if (icon.solid) {
    if (localTiers) throw new Error(`${key}: a solid drawing with local stroke tiers is not supported`)
    return `${header}import { ${imports} } from '../EqbIcon'\n\nexport function ${name}({ variant, ...props }: EqbIconProps) {\n  const line = <>${line}</>\n  return (\n    <EqbIcon${stroke} {...props}>\n      {variant === undefined ? line : <>\n        <EqbIconFace shown={variant === 'line'}>{line}</EqbIconFace>\n        <EqbIconFace shown={variant === 'fill'}>${fillLine}</EqbIconFace>\n      </>}\n    </EqbIcon>\n  )\n}\n`
  }
  const tierImport = localTiers ? "import { eqbDisplayStrokeScale, eqbInlineStrokeScale } from '../strokeTiers'\n" : ''
  return `${header}import { ${imports} } from '../EqbIcon'\n${tierImport}\nexport function ${name}({ ${sizeProp}variant = 'line', ...props }: EqbIconProps) {\n${sizeSetup}  return (\n    <EqbIcon${stroke}${sizeAttr} {...props}>\n      {variant === 'fill' && ${fillShape ? `<g fill="currentColor" fillOpacity={0.16} stroke="none">${fillShape}</g>` : 'null'}}\n      {variant === 'fill' ? <>${fillLine}</> : <>${line}</>}\n    </EqbIcon>\n  )\n}\n`
}

await mkdir(outputDir, { recursive: true })
for (const [key, icon] of Object.entries(iconSet)) {
  await writeFile(join(outputDir, `${key}.tsx`), componentSource(key, icon))
}
console.log(`Generated ${Object.keys(iconSet).length} EQB icons in app/src/icons/generated`)
