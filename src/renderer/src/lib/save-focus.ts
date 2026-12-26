import { tick } from 'svelte'

// Keep focus in the form while its fields are inert. On failure, return only if the user stayed on Save.
export function focusSave(button: HTMLButtonElement): () => void {
  const field = document.activeElement
  button.focus({ preventScroll: true })
  return () => {
    void tick().then(() => {
      if (document.activeElement === button && field instanceof HTMLElement) field.focus()
    })
  }
}
