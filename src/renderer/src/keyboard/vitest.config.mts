import { defineConfig } from 'vitest/config'

// pnpm test:keyboard. Not a part of pnpm test: these tests open a (hidden) window.
export default defineConfig({
  test: {
    include: ['src/renderer/src/keyboard/{keyboard,buttons}.ts'],
    globalSetup: ['src/renderer/src/keyboard/setup.ts'],
    maxWorkers: 2,
    // Long enough for a busy PC. The tests wait for a state, so on a quiet one they go on at once.
    testTimeout: 60_000,
    hookTimeout: 120_000,
    expect: { poll: { timeout: 15_000 } }
  }
})
