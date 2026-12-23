// BUB-553: api.mjs imports this first, so it runs before any other module does.
// Logging is not up yet; api.mjs logs the result once it is.
import { startMainMemoryAccounting } from './unitMemoryCgroup.mjs'

export const mainMemoryAccounting = startMainMemoryAccounting()
