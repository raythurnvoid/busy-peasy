import { vi } from 'vitest'

// For tests: the lines written to the log from now on. IDs, ports and times differ in every run.
export function watchLog(): () => string[] {
  const info = vi
    .spyOn(console, 'info')
    .mockImplementation(() => {})
    .mockClear()
  return () =>
    info.mock.calls.map(([line]) =>
      String(line)
        .replace(/^Login [0-9a-f]{6}:/, 'Login ID:')
        .replace(/port \d+/, 'port N')
        .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/, 'TIME')
        .replace(/in \d+\.\d s/, 'in N s')
    )
}
