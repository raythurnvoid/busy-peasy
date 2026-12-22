import type { SignIn } from '../../../shared/api'

// Main owns sign-in. This page only displays the latest state.
export const signIn = $state<{ current: SignIn }>({ current: null })

// Electron prefixes errors from main with "Error invoking remote method 'api': Error: ".
export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message.replace(/^Error invoking remote method 'api': (\w*Error: )?/, '') : String(e)
}
