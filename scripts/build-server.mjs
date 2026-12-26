import { cpSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { build } from 'vite'

const outDir = resolve(process.argv[2] || 'dist/server')
const version =
  process.argv[3] === '--upgrade-fixture'
    ? '0.0.0'
    : JSON.parse(readFileSync('package.json', 'utf8')).version
await build({
  configFile: false,
  envDir: false,
  publicDir: false,
  define: { SERVER_VERSION: JSON.stringify(version) },
  ssr: { noExternal: ['jose'] },
  build: {
    ssr: 'src/main/server/index.ts',
    target: 'node24',
    outDir,
    emptyOutDir: false,
    rolldownOptions: { output: { entryFileNames: 'server.mjs' } }
  }
})
for (const name of ['owner-page', 'busy-peasy.mjs'])
  cpSync('resources/' + name, join(outDir, name), { recursive: true })
writeFileSync(join(outDir, 'version'), version + '\n')
cpSync('node_modules/jose/LICENSE.md', join(outDir, 'jose-LICENSE.md'))
