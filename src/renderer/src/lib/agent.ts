import { tick } from 'svelte'

// Agent commands that use the screen like a screen reader user: list the controls by role and name, click one, fill one.
// Refs are positions in the last snapshot, so they are valid until the next snapshot or action.

export interface Control {
  ref: number
  role: string
  name: string
  // The nearest named group around it, which a screen reader also says: "Meetings" for its "Add reminder".
  group?: string
  value?: string
  checked?: boolean
  pressed?: boolean
  selected?: boolean
  // The option that Enter picks.
  active?: true
  expanded?: boolean
  disabled?: true
  // The key that does the same, like "S" for Settings.
  shortcut?: string
}

const CONTROLS = [
  'button',
  'a[href]',
  'input:not([type="hidden"])',
  'textarea',
  '[role="button"]',
  '[role="link"]',
  '[role="menuitem"]',
  '[role="menuitemradio"]',
  '[role="option"]',
  '[role="gridcell"]',
  '[role="tab"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="combobox"]'
].join(', ')
const MAX_NAME = 200

let last: HTMLElement[] = []

const clean = (text: string | null | undefined): string => (text ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME)

// A <label> around its field: without the field.
function labelText(label: HTMLLabelElement): string {
  const copy = label.cloneNode(true) as HTMLElement
  for (const field of copy.querySelectorAll('textarea, input')) field.remove()
  return copy.textContent ?? ''
}

// The accessible name, in the browser's order: aria-labelledby, aria-label, a <label>, the text, then the placeholder.
function nameOf(el: HTMLElement): string {
  const by = el.getAttribute('aria-labelledby')
  if (by) return clean(by.split(' ').map((id) => document.getElementById(id)?.textContent).join(' '))
  const label = el.getAttribute('aria-label')
  if (label) return clean(label)
  const labels = (el as HTMLInputElement).labels
  if (labels?.length) return clean([...labels].map(labelText).join(' '))
  const own = el instanceof HTMLInputElement ? '' : clean(el.textContent)
  return own || clean(el.getAttribute('placeholder'))
}

function roleOf(el: HTMLElement): string {
  const role = el.getAttribute('role')
  if (role) return role
  if (el instanceof HTMLButtonElement) return 'button'
  if (el instanceof HTMLAnchorElement) return 'link'
  if (el instanceof HTMLInputElement) {
    if (el.type === 'checkbox' || el.type === 'radio') return el.type
    return el.type === 'button' || el.type === 'submit' ? 'button' : 'textbox'
  }
  return 'textbox'
}

// A group without a legend or label has no name, so the next one up counts.
function groupOf(el: HTMLElement): string | undefined {
  for (let group = el.parentElement?.closest('[role="group"], fieldset'); group; group = group.parentElement?.closest('[role="group"], fieldset')) {
    const legend = group instanceof HTMLFieldSetElement ? group.querySelector(':scope > legend') : null
    const name = legend ? clean(legend.textContent) : group.getAttribute('aria-label') && nameOf(group as HTMLElement)
    if (name) return name
  }
  return undefined
}

// A boolean ARIA state, or undefined when it is not set.
function state(el: HTMLElement, name: string): boolean | undefined {
  const value = el.getAttribute(name)
  return value === null ? undefined : value === 'true'
}

// Only what the user can reach: inside the top modal dialog if one is open, shown, and not hidden from screen readers.
function controls(): HTMLElement[] {
  // Quick Create is a popover. While it saves, a calendar click could replace its draft.
  const root =
    [...document.querySelectorAll<HTMLDialogElement>('dialog:modal')].at(-1) ??
    document.querySelector('form > [inert]')?.parentElement ??
    document.body
  return [...root.querySelectorAll<HTMLElement>(CONTROLS)].filter(
    (el) => el.checkVisibility({ visibilityProperty: true }) && !el.closest('[aria-hidden="true"], [inert]')
  )
}

// The name of the top dialog, popover or menu. null: none.
export function openDialog(): string | null {
  const dialog = [...document.querySelectorAll<HTMLElement>('dialog:modal, [role="dialog"], [role="menu"]')].at(-1)
  return dialog ? nameOf(dialog) || 'Dialog' : null
}

// messages: what screen readers announce now, like "Event saved" or an error under a form.
export function snapshot(): { dialog: string | null; messages: string[]; focused: number | null; controls: Control[] } {
  last = controls()
  const focused = last.indexOf(document.activeElement as HTMLElement)
  return {
    dialog: openDialog(),
    messages: [...document.querySelectorAll('[role="alert"], [role="status"]')]
      .filter((el) => el.checkVisibility())
      .map((el) => clean(el.textContent))
      .filter((text) => text),
    focused: focused === -1 ? null : focused,
    controls: last.map((el, ref) => {
      const control: Control = { ref, role: roleOf(el), name: nameOf(el), group: groupOf(el) }
      if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) control.checked = el.checked
      else if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) control.value = el.value
      else if (control.role === 'combobox') control.value = clean(el.textContent)
      control.checked ??= state(el, 'aria-checked')
      control.pressed = state(el, 'aria-pressed')
      control.selected = state(el, 'aria-selected')
      if (control.role === 'option' && el.hasAttribute('data-active-item')) control.active = true
      control.expanded = state(el, 'aria-expanded')
      if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') control.disabled = true
      control.shortcut = el.getAttribute('aria-keyshortcuts') ?? undefined
      return control
    })
  }
}

// By ref from the last snapshot, or by name (any case) and maybe role among the controls on screen now.
function find(target: { ref?: unknown; name?: unknown; role?: unknown }): HTMLElement {
  const missing = (message: string): Error =>
    new Error(
      document.querySelector('form > [inert]') ? 'The form is saving. Please wait.' : message
    )
  if (target.ref !== undefined) {
    const el = last[target.ref as number]
    if (!controls().includes(el)) throw missing('This ref is gone. Take a new snapshot.')
    return el
  }
  if (typeof target.name !== 'string') throw new Error('Give a ref or a name.')
  const name = target.name.toLowerCase()
  const found = controls().filter((el) => nameOf(el).toLowerCase() === name && (!target.role || roleOf(el) === target.role))
  if (found.length === 0) throw missing(`No control is named "${target.name}". Take a snapshot to see the names.`)
  if (found.length > 1) throw new Error(`${found.length} controls are named "${target.name}". Use a ref from a snapshot.`)
  return found[0]
}

// Waits for Svelte to draw the change, then lists the controls again.
async function after(): Promise<ReturnType<typeof snapshot>> {
  await tick()
  return snapshot()
}

export async function click(target: { ref?: unknown; name?: unknown; role?: unknown }): Promise<ReturnType<typeof snapshot>> {
  const el = find(target)
  if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') throw new Error('This control is disabled.')
  // The focus stays on the field of a list, like with the mouse.
  if (roleOf(el) !== 'option') el.focus()
  el.click()
  return after()
}

// Sets the value the way typing does, so Svelte's bind:value and change handlers see it.
export async function fill(target: { ref?: unknown; name?: unknown; value?: unknown }): Promise<ReturnType<typeof snapshot>> {
  const el = find(target)
  if (typeof target.value !== 'string') throw new Error('Give a value.')
  const value = target.value
  if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
    // Like the mouse: this closes an open list.
    el.focus()
    if (el.checked !== (value === 'true')) el.click()
    return after()
  }
  if (el instanceof HTMLButtonElement && roleOf(el) === 'combobox') {
    if (el.disabled) throw new Error('This control is disabled.')
    // Its options are in the page only while its list is open (SelectField).
    const closed = el.getAttribute('aria-expanded') !== 'true'
    if (closed) el.click()
    await tick()
    const options = [...document.getElementById(el.getAttribute('aria-controls')!)!.querySelectorAll<HTMLElement>('[role="option"]')]
    const option = options.find((o) => o.dataset.value === value || clean(o.textContent).toLowerCase() === value.toLowerCase())
    if (!option) {
      if (closed) el.click()
      throw new Error(`No option "${value}". Options: ${options.map((o) => clean(o.textContent)).join(', ')}`)
    }
    option.click()
    return after()
  }
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    el.value = value
  } else {
    throw new Error('This control is not a field.')
  }
  el.focus()
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
  return after()
}
