import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import template from './agent-skill.md?raw'

// The line that marks a SKILL.md as ours. A busy-peasy skill without it is the user's own, and stays.
const MARK = '<!-- Busy Peasy writes this file'

// Writes the busy-peasy agent skill, so agents use the app for calendar work instead of a browser. Claude Code reads
// ~/.claude/skills; Codex and other agents read ~/.agents/skills. Only for agents that are installed (their folder is
// there), and again at every start, so the CLI path and the text follow the app's updates. The uninstaller removes it
// (build/installer.nsh).
export function installSkill(home: string, cli: string): void {
  const text = template.replaceAll('{{cli}}', cli)
  const roots = [
    existsSync(join(home, '.claude')) && join(home, '.claude', 'skills'),
    (existsSync(join(home, '.agents')) || existsSync(join(home, '.codex'))) &&
      join(home, '.agents', 'skills')
  ]
  for (const root of roots) {
    if (!root) continue
    const file = join(root, 'busy-peasy', 'SKILL.md')
    const old = existsSync(file) ? readFileSync(file, 'utf8') : undefined
    if (old === text || (old !== undefined && !old.includes(MARK))) continue
    mkdirSync(join(root, 'busy-peasy'), { recursive: true })
    writeFileSync(file, text)
  }
}
