import {
  tooltip,
  type TooltipText,
  type TooltipTextOptions
} from 'html-blazing-popovers/svelte/tooltip'
import type { Attachment } from 'svelte/attachments'

// Hover texts as small stone tablets (.tip in app.css), in place of the browser's title="".

// True while the user moves the focus with the keyboard. A focus that the app sets, like the first button of a dialog,
// shows no tip: it would cover the other choices.
const MOVES = ['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End']
let moving = false
window.addEventListener('keydown', (e) => (moving = MOVES.includes(e.key)), true)
window.addEventListener('pointerdown', () => (moving = false), true)
window.addEventListener('blur', () => (moving = false))

// key: its shortcut, drawn as a small key after the text. A tip is only for the eyes, so a control still needs its own
// name, and screen readers and agents (agent.ts) get the shortcut from aria-keyshortcuts.
export function tip(
  text: TooltipText,
  key?: string,
  options?: TooltipTextOptions
): Attachment<HTMLElement> {
  const show = tooltip(text, {
    class: 'tip',
    'data-key': key,
    placement: 'bottom',
    // The pointer goes through it to the page.
    interactive: false,
    // One Esc still closes the dialog or popover under it.
    consumeEscape: false,
    // It would lie over a dragged event.
    closeOnPress: true,
    showOnFocus: () => moving,
    ...options
  })
  return (el) => {
    if (key) el.setAttribute('aria-keyshortcuts', key === 'Esc' ? 'Escape' : key)
    return show(el)
  }
}

// One pixel can come from rounding. A tall font can be a few pixels higher than its line without a cut.
const isCut = (el: Element): boolean =>
  el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 4

// The whole text of an element that the layout cuts, or of only its parts that are cut, each on its own line.
export function cutText(el: HTMLElement): string {
  const parts = isCut(el) ? [el] : ([...el.children] as HTMLElement[]).filter(isCut)
  return parts.map((part) => part.innerText).join('\n')
}

export const cutTip = tip(cutText)

// The address behind a name. Outlook often stores the address as the name: then there is nothing to add.
export function hiddenEmail(person: { name?: string; email: string }): string | undefined {
  return person.name && person.name.toLowerCase() !== person.email.toLowerCase()
    ? person.email
    : undefined
}
