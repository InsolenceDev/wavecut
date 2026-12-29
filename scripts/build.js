import { cp, mkdir, copyFile } from 'node:fs/promises'

await mkdir('dist', { recursive: true })
await cp('src', 'dist', { recursive: true })
await cp('licenses', 'dist/licenses', { recursive: true })
await copyFile('LICENSE', 'dist/LICENSE')
await copyFile(
  'node_modules/@fontsource-variable/space-grotesk/files/space-grotesk-latin-wght-normal.woff2',
  'dist/space-grotesk.woff2'
)
