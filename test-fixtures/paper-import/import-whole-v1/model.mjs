// In place of the embedding model: a vector of the right size made from the text itself.
import { createHash } from 'node:crypto'
import { EMBEDDING_DIMENSIONS } from '../../../shared/similar/profile.mjs'

export const env = {}
export const pipeline = async () => async text => {
  const data = Float32Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) => createHash('sha256').update(`${i >> 5}:${text}`).digest()[i & 31] - 127.5)
  const length = Math.hypot(...data)
  return { data: data.map(value => value / length) }
}
