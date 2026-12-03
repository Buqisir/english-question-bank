import core from './paperFontCore.json'
import { fetchPaperFontBytes, isPaperFontRegistered } from './paperFontBytes'

export function preloadPaperFonts() {
  for (const asset of core) {
    // The FontFace loader shares both the fetch and integrity check.
    // Its own rejection path handles a failure when that face is demanded.
    if (!isPaperFontRegistered(asset)) void fetchPaperFontBytes(asset)
  }
}
