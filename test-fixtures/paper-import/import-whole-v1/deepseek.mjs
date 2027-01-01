// Stands in for the model behind the OpenCode Go plan: streams what `answer` says to each request, in small pieces.
import http from 'node:http'

/** @param answer (request body, count) → the text to stream, or { status } to refuse, or { cut: text } to break off */
export async function openDeepSeek(answer) {
  const asked = []
  const server = http.createServer(async (request, response) => {
    const parts = []
    for await (const part of request) parts.push(part)
    const body = JSON.parse(Buffer.concat(parts))
    asked.push({ body, headers: request.headers })
    const reply = await answer(body, asked.length)
    if (reply?.status) return response.writeHead(reply.status).end('refused')
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    const bytes = Buffer.from(`${(reply?.cut ?? reply).match(/[^]{1,997}/gu).map(content => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`).join('')}${reply?.cut ? '' : `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, opencode: { list_cost: 0.01 } } })}\n\ndata: [DONE]\n\n`}`)
    // Pieces that cut Chinese characters and lines in two.
    for (let at = 0; at < bytes.length; at += 4001) response.write(bytes.subarray(at, at + 4001))
    if (reply?.cut) setTimeout(() => response.destroy(), 20)
    else response.end()
  })
  await new Promise(resolve => { server.listen(0, '127.0.0.1', resolve) })
  return { url: `http://127.0.0.1:${server.address().port}/v1/chat/completions`, asked, close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }) }
}

/** Which group a request is about, and what it asks for. */
export function readAsk({ messages }) {
  const text = typeof messages[0].content === 'string' ? messages[0].content : messages[0].content[0].text
  return { text, group: /"group":"([\w-]+)"/u.exec(text)[1], change: messages.length > 1 ? messages.at(-1).content : null, draft: messages[1] ? JSON.parse(messages[1].content) : null }
}
