import { defineConfig } from 'vite'
import { resolve } from 'node:path'
export default defineConfig({
  server: { port: 5199, strictPort: true },
  build: { target: 'es2022', rollupOptions: { input: { a: resolve('a.html'), b: resolve('b.html'), c: resolve('c.html'), e: resolve('e.html') } } },
})
