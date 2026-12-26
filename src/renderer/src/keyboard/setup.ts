import { svelte } from '@sveltejs/vite-plugin-svelte'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'vite'
import type { TestProject } from 'vitest/node'

declare module 'vitest' {
  interface ProvidedContext {
    keyboardPage: string
  }
}

// Both hidden windows read the same page. Each has its own profile in window.ts.
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const folder = await mkdtemp(join(tmpdir(), 'busy-peasy-page-'))
  const clean = (): Promise<void> =>
    rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  try {
    await build({
      configFile: false,
      root: import.meta.dirname,
      base: './',
      logLevel: 'error',
      plugins: [svelte({ configFile: join(process.cwd(), 'svelte.config.mjs') })],
      build: { outDir: folder, minify: false, chunkSizeWarningLimit: Infinity }
    })
    project.provide('keyboardPage', join(folder, 'index.html'))
    return clean
  } catch (error) {
    await clean()
    throw error
  }
}
