import path from 'node:path'

// Where a page loads a pre-bundled dependency from. The check runner moves the cache out of app/
// (BUB-659), so '/node_modules/.vite/deps' is wrong there and gives the page a second React.
// Same rule as Vite's own createIsOptimizedDepUrl: another spelling would not wait for the optimizer.
export function viteDepsUrl({ config }) {
  const relative = path.posix.relative(config.root, config.cacheDir)
  return `${relative.startsWith('../') ? `/@fs${config.cacheDir}` : `/${relative}`}/deps`
}
