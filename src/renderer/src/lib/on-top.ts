// Keeps an element above the popovers and menus of html-blazing-popovers. They are in the browser's top layer, where
// z-index does nothing and the last one shown is on top. So the element goes there too, and again after each new one.
// It needs popover="manual" and its own display, so it is also visible outside the top layer.
export function onTop(el: HTMLElement): () => void {
  function lift(): void {
    // Not over a modal dialog: a click there does nothing, and the dialog dims the page behind it.
    if (!el.isConnected || document.querySelector('dialog:modal')) return
    el.hidePopover()
    el.showPopover()
  }
  function onToggle(e: ToggleEvent): void {
    // A closed dialog can leave a popover open.
    const closed = e.target instanceof HTMLDialogElement && e.newState === 'closed'
    const shown =
      e.newState === 'open' &&
      (e.target as HTMLElement).matches('.np-PopoverPositioner, .np-MenuPositioner')
    // This event comes just before the change. The frame is before the next paint.
    if (closed || shown) requestAnimationFrame(lift)
  }
  lift()
  document.addEventListener('beforetoggle', onToggle, true)
  return () => document.removeEventListener('beforetoggle', onToggle, true)
}
