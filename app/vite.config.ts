import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'node:path'
import { paperContractBrowserPlugin } from './paperContractBrowserPlugin.ts'

const apiPort = Number(process.env.QUESTION_BANK_API_PORT || 8787)

// https://vite.dev/config/
export default defineConfig({
  // Set per check by scripts/lib/verificationCommandRunner.mjs, so checks running together do not
  // rebuild each other's dependencies (BUB-659). Unset for `npm run dev`: Vite's own default.
  cacheDir: process.env.EQB_VITE_CACHE_DIR || undefined,
  // tailwindcss() 只编课件台编辑器那一份样式（app/src/features/deck/openmaic/deck-editor.css，
  // source(none) + 只扫 @openmaic 两个包）；别的 CSS 里没有 Tailwind 指令，产物不变（BUB-473）。
  plugins: [paperContractBrowserPlugin(import.meta.dirname), react(), tailwindcss()],
  server: {
    allowedHosts: process.env.AMP_ORB ? true : undefined,
    // Issue #21-B1 / Issue #30 gate 2 (PR #32 review fix): the React
    // paper-surface prototype imports primitive style tokens from
    // `shared/papersurface/tokens.mjs` at the repo root. Once fs.allow is
    // explicit, Vite no longer implicitly allows the app package root, so
    // keep `app/` itself plus the `shared/` sibling — and only those.
    //
    // We deliberately do NOT allow the whole repo root (`..`). The
    // narrower allow keeps the dev server from serving anything outside
    // `app/` and `shared/` (e.g. `server/`, `data/`, `imports/`,
    // `exports/`, raw PDFs, knowledge/, prompts/). The shared module
    // is pure ESM primitives — no CSS, no JSX, no React — so the
    // narrow allow is sufficient.
    fs: {
      allow: [path.resolve(__dirname), path.resolve(__dirname, '../shared')],
    },
    proxy: {
      '/api': `http://127.0.0.1:${apiPort}`,
      '/paper-assets': `http://127.0.0.1:${apiPort}`,
      '/user-space': `http://127.0.0.1:${apiPort}`,
    },
  },
})
