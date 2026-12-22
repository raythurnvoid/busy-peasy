import { onMount } from 'svelte'
import { APPROVAL_ARM_MS, mayAnswer, rearmOnKey } from '../../../shared/approval'

// Account and agent questions share the same protection against scripted clicks and keys already on their way.
export function questionGate(kind: 'agent' | 'account' | 'discard'): {
  readonly armed: boolean
  rearm(): void
  keydown(e: KeyboardEvent): void
  allows(e: Event): boolean
} {
  const protectedAnswer = kind !== 'discard'
  let armedSince: number | null = null
  let armed = $state(!protectedAnswer)
  let timer: ReturnType<typeof setTimeout>

  function rearm(): void {
    if (!protectedAnswer) return
    clearTimeout(timer)
    armed = false
    armedSince = document.hasFocus() ? Date.now() : null
    if (armedSince !== null) timer = setTimeout(() => (armed = true), APPROVAL_ARM_MS)
  }

  onMount(() => {
    void window.api.questionOpen(true)
    rearm()
    window.addEventListener('focus', rearm)
    window.addEventListener('blur', rearm)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('focus', rearm)
      window.removeEventListener('blur', rearm)
      void window.api.questionOpen(!!document.querySelector('dialog[open][role="alertdialog"]'))
    }
  })

  return {
    get armed() {
      return armed
    },
    rearm,
    keydown(e: KeyboardEvent): void {
      e.stopPropagation()
      if (rearmOnKey(e, kind === 'agent')) rearm()
    },
    allows(e: Event): boolean {
      return !protectedAnswer || mayAnswer(e, armedSince, Date.now())
    }
  }
}
