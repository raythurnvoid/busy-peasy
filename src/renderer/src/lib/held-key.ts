// While a key is held down, Windows sends it again and again. The first press may have moved the focus. Then the next
// ones would answer a new question, save an event that nobody typed, or type into a field that just opened. So after
// the first press a held key only moves, or types in the field where it went down.
// J, K, N and P show the next or the previous days.
const MOVES = /^(Tab|Home|End|Arrow.+|Page.+|[jknp])$/i
let pressed: EventTarget | null = null

// These act once also when the focus stays, such as Save after a failed save.
function acts(e: KeyboardEvent): boolean {
  const field = e.target as Element
  if (e.key === 'Enter') return !field.matches('textarea')
  if (e.key === 'Delete' || e.key === 'Backspace') return !field.matches('input, textarea')
  return e.key === 'Escape' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's')
}

// A key that comes back from another program went down there.
window.addEventListener('blur', () => (pressed = null))

// First on the window, so no other handler sees such a key.
window.addEventListener(
  'keydown',
  (e) => {
    if (!e.repeat) pressed = e.target
    else if (!MOVES.test(e.key) && (e.target !== pressed || acts(e))) {
      e.preventDefault()
      e.stopImmediatePropagation()
    }
  },
  true
)
