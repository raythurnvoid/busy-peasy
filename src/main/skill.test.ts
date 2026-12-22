import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installSkill } from './skill'

let home: string
const claudeSkill = (): string => join(home, '.claude', 'skills', 'busy-peasy', 'SKILL.md')
const agentsSkill = (): string => join(home, '.agents', 'skills', 'busy-peasy', 'SKILL.md')

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'busy-peasy-skill-'))
})

afterEach(() => {
  rmSync(home, { recursive: true, force: true })
})

describe('installSkill', () => {
  it('writes the skill with the CLI path for the installed agents only', () => {
    mkdirSync(join(home, '.codex'))
    installSkill(home, 'C:\\Apps\\busy-peasy.mjs')
    const text = readFileSync(agentsSkill(), 'utf8')
    expect(text).toMatch(/^---\nname: busy-peasy\n/)
    expect(text).toContain('node "C:\\Apps\\busy-peasy.mjs" <method>')
    expect(text).not.toContain('{{cli}}')
    expect(text).toContain('Do not register under another name')
    // No Claude Code here: no .claude folder.
    expect(existsSync(join(home, '.claude'))).toBe(false)

    mkdirSync(join(home, '.claude'))
    installSkill(home, 'C:\\Apps\\busy-peasy.mjs')
    expect(readFileSync(claudeSkill(), 'utf8')).toBe(text)
  })

  it('updates its own skill but keeps a busy-peasy skill the user wrote', () => {
    mkdirSync(join(home, '.claude', 'skills', 'busy-peasy'), { recursive: true })
    mkdirSync(join(home, '.agents', 'skills', 'busy-peasy'), { recursive: true })
    writeFileSync(
      claudeSkill(),
      '---\nname: busy-peasy\n---\n<!-- Busy Peasy writes this file. -->\nold'
    )
    writeFileSync(agentsSkill(), '---\nname: busy-peasy\n---\nmine')
    installSkill(home, 'C:\\New\\busy-peasy.mjs')
    expect(readFileSync(claudeSkill(), 'utf8')).toContain('node "C:\\New\\busy-peasy.mjs" <method>')
    expect(readFileSync(agentsSkill(), 'utf8')).toBe('---\nname: busy-peasy\n---\nmine')
  })
})
