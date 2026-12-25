// For the oninvalidcapture of a form. No message bubble of the browser: each wrong field shows its own red text
// (oninvalid), and the first one gets the focus.
export async function focusWrong(e: Event & { currentTarget: HTMLFormElement }): Promise<void> {
  e.preventDefault()
  const first = e.currentTarget.querySelector('input:invalid') as HTMLInputElement
  if (e.target !== first) return
  first.focus()
  // The text comes below the field, maybe out of view. Not tick(): after a click or Enter it ends before oninvalid runs.
  await new Promise(requestAnimationFrame)
  document
    .getElementById(first.getAttribute('aria-describedby')!)
    ?.scrollIntoView({ block: 'nearest' })
}
