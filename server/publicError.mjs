// Health check S4 (2026-12-09): a 500 must not hand the raw error to the
// browser (SQLite messages, file paths, stack fragments). Handlers that mean
// to tell the user something throw short Chinese messages ('题组未找到。'),
// which the pages show; those pass through. Everything else is replaced, and
// the original stays in the server log next to the request id.

export const GENERIC_SERVER_ERROR = '服务器出错了，请稍后再试。'

export function publicErrorMessage(error) {
  if (error?.expose === true && typeof error.message === 'string') return error.message
  const message = error instanceof Error ? error.message : String(error ?? '')
  const userFacing = /[一-鿿]/.test(message)
    && message.length <= 200
    && !/[\\/]|sqlite|\bat [\w.<>]+ \(|errno|ENOENT|EACCES/i.test(message)
  return userFacing ? message : GENERIC_SERVER_ERROR
}
