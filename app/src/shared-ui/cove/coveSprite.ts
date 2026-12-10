/** 生态物件精灵图：整页插一次（见 coveSymbols.tsx 文件头）。 */
import { useEffect } from 'react'
import { COVE_OBJECTS, type CoveObjectKey } from './coveObjects.ts'

const SPRITE_ID = 'eqb-cove-symbols'
export const coveSymbolId = (key: CoveObjectKey) => `eqb-cove-${key}`

function ensureSprite() {
  if (typeof document === 'undefined' || document.getElementById(SPRITE_ID)) return
  const NS = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(NS, 'svg')
  svg.id = SPRITE_ID
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('width', '0')
  svg.setAttribute('height', '0')
  svg.style.position = 'absolute'
  svg.innerHTML = `<defs>${(Object.keys(COVE_OBJECTS) as CoveObjectKey[])
    .map((key) => `<symbol id="${coveSymbolId(key)}" viewBox="0 0 240 240">${COVE_OBJECTS[key]}</symbol>`).join('')}</defs>`
  document.body.appendChild(svg)
}

export function useCoveSymbols() {
  useEffect(ensureSprite, [])
}

export function isCoveObject(kind: string): kind is CoveObjectKey {
  return Object.prototype.hasOwnProperty.call(COVE_OBJECTS, kind)
}

