// node:sqlite uses the compiled limit. Keep individual statements small even
// when the build permits a much larger number of variables.
export function sqliteBatchSize(db, { limit = 500 } = {}) {
  const configured = db.prepare('PRAGMA compile_options').all()
    .map(row => row.compile_options).find(option => option.startsWith('MAX_VARIABLE_NUMBER='))
  const maximum = configured ? Number(configured.split('=')[1]) : 999
  const size = Math.floor(Math.min(maximum, limit))
  if (size < 1) throw new Error('SQLite statement has no capacity for a batch')
  return size
}

export function* sqliteBatches(values, size) {
  for (let start = 0; start < values.length; start += size) yield values.slice(start, start + size)
}

export const placeholders = values => values.map(() => '?').join(', ')
