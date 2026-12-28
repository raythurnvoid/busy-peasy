import { cpSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { build } from 'vite'

const outDir = resolve(process.argv[2] || 'dist/server')
// The same public Desktop client as the Windows app. Never use Web credentials here.
const clientId = process.env.MAIN_VITE_GOOGLE_CLIENT_ID || ''
const clientSecret = process.env.MAIN_VITE_GOOGLE_CLIENT_SECRET || ''
if (process.env.REQUIRE_DESKTOP_CLIENT && (!clientId || !clientSecret))
  throw new Error('Missing Google Desktop client build inputs')
const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
await build({
  configFile: false,
  envDir: false,
  publicDir: false,
  define: {
    SERVER_VERSION: JSON.stringify(version),
    DESKTOP_CLIENT_ID: JSON.stringify(clientId),
    DESKTOP_CLIENT_SECRET: JSON.stringify(clientSecret)
  },
  ssr: { noExternal: ['jose'] },
  build: {
    ssr: 'src/main/server/index.ts',
    target: 'node24',
    outDir,
    emptyOutDir: false,
    rolldownOptions: { output: { entryFileNames: 'server.mjs' } }
  }
})
cpSync('resources/busy-peasy.mjs', join(outDir, 'busy-peasy.mjs'))
writeFileSync(join(outDir, 'version'), version + '\n')
cpSync('node_modules/jose/LICENSE.md', join(outDir, 'jose-LICENSE.md'))
