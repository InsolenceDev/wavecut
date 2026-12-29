import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { resolve, sep, extname } from 'node:path'

const root = resolve('dist')
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2' }

export const server = createServer(async (request, response) => {
  try {
    const path = new URL(request.url, 'http://localhost').pathname
    const file = resolve(root, path === '/' ? 'index.html' : path.slice(1))
    if (!file.startsWith(root + sep)) return response.writeHead(404).end()
    const data = await readFile(file)
    response.writeHead(200, { 'Content-Type': types[extname(file)] || 'text/plain' }).end(data)
  } catch {
    response.writeHead(404).end()
  }
})
