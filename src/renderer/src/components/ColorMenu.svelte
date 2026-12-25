<script lang="ts">
  import { Menu, MenuItem, MenuItemRadio, MenuProvider } from 'html-blazing-popovers/svelte/menu'
  import type { Account, Calendar, CalendarEvent } from '../../../shared/api'
  import { isInvite, labelsHint } from '../../../shared/events'
  import { textOn } from '../lib/color'
  import { tip } from '../lib/tip'

  // Google's right-click menu on an event: Delete, a line, the calendar's colors and Default. Left/Up: previous,
  // Right/Down: next, like Google. The first item with data-autofocus takes focus: the checked color, else Default, so
  // Shift+F10 then Enter never deletes.
  let {
    event,
    calendar,
    account,
    anchor,
    onclose,
    ondelete,
    onpick,
    onsignin
  }: {
    event: CalendarEvent
    calendar: Calendar
    account: Account | undefined
    anchor: DOMRect
    onclose: () => void
    ondelete: () => void
    // A key of calendar.colors, or null for Default.
    onpick: (key: string | null) => void
    onsignin: () => void
  } = $props()

  const invite = $derived(isInvite(event))
  // Short forms of the popover's words: Outlook declines an invite, Google only takes it off.
  const deleteLabel = $derived(event.cancelled || (invite && account?.provider === 'google') ? 'Remove' : invite ? 'Decline and remove' : 'Delete')
  // Outside the main calendar, removing an invite would act in the owner's name, like in the popover.
  const canDelete = $derived(!invite || calendar.isPrimary)
  // A canceled event can only be removed, like Google.
  const colors = $derived(event.cancelled ? [] : calendar.colors)
  const hint = $derived(!event.cancelled && labelsHint(calendar, account))
  const CHECK = 'M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z'
</script>

<MenuProvider placement="right-start" orientation="both" virtualFocus={false} open setOpen={onclose}>
  <Menu
    modal
    slide
    gutter={8}
    class="popover-card pz-panel"
    style="width: 20rem"
    aria-label={event.title || '(No title)'}
    aria-description="Event options"
    getAnchorRect={() => anchor}
  >
    <div class="menu">
      {#if canDelete}
        <MenuItem data-autofocus={colors.length === 0} onclick={ondelete}>
          {#snippet render(props)}
            <button type="button" class="item" {...props}>{deleteLabel}</button>
          {/snippet}
        </MenuItem>
      {/if}
      {#if colors.length > 0}
        {#if canDelete}<div class="line" role="separator"></div>{/if}
        <div class="swatches">
          {#each colors as color (color.key)}
            <MenuItemRadio
              checked={event.colorKey === color.key}
              hideOnClick
              data-autofocus={event.colorKey === color.key}
              aria-label={color.name}
              onclick={() => onpick(color.key)}
            >
              {#snippet render(props)}
                <button type="button" class="swatch" style:--c={color.color} {...props} {@attach tip(color.name)}>
                  <!-- textOn: a white check is not seen on Banana. -->
                  {#if event.colorKey === color.key}<svg viewBox="0 0 24 24" aria-hidden="true" style:fill={textOn(color.color)}><path d={CHECK} /></svg>{/if}
                </button>
              {/snippet}
            </MenuItemRadio>
          {/each}
        </div>
        <!-- Outlook has no Default: it takes off the categories that have a color, and keeps the others. -->
        <MenuItemRadio checked={event.colorKey === null} hideOnClick data-autofocus="true" onclick={() => onpick(null)}>
          {#snippet render(props)}
            <button
              type="button"
              class="item"
              {...props}
              {@attach tip(account?.provider === 'outlook' ? 'Remove color categories' : null)}
            >
              <span class="ring" style:--c={calendar.color}>
                {#if event.colorKey === null}<svg viewBox="0 0 24 24" aria-hidden="true"><path d={CHECK} /></svg>{/if}
              </span>
              Default
            </button>
          {/snippet}
        </MenuItemRadio>
      {/if}
      {#if hint}
        <MenuItem data-autofocus="true" onclick={onsignin}>
          {#snippet render(props)}
            <button type="button" class="item" {...props}>Sign in again to see all event colors</button>
          {/snippet}
        </MenuItem>
      {/if}
    </div>
  </Menu>
</MenuProvider>

<style>
  .menu {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }

  .item {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    min-height: 2.5rem;
    padding: 0 1rem;
    border: 0;
    border-radius: var(--radius);
    background: none;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .item:hover,
  .item:focus-visible {
    background: var(--hover);
  }

  .line {
    height: 1px;
    margin: 0.25rem 0;
    background: var(--line);
  }

  /* 9 per row, like Google's right-click menu. */
  .swatches {
    display: grid;
    grid-template-columns: repeat(9, 1.75rem);
    gap: 0.25rem;
    padding: 0.25rem 0.5rem;
  }

  .swatch {
    display: grid;
    place-items: center;
    width: 1.75rem;
    height: 1.75rem;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: var(--c);
    cursor: pointer;
  }

  .swatch:focus-visible {
    outline: 2px solid var(--on-surface);
    outline-offset: 2px;
  }

  .swatch svg {
    width: 1.125rem;
    height: 1.125rem;
  }

  .ring {
    display: grid;
    place-items: center;
    width: 1.25rem;
    height: 1.25rem;
    border: 2px solid var(--c);
    border-radius: 50%;
  }

  .ring svg {
    width: 0.875rem;
    height: 0.875rem;
    fill: var(--on-surface);
  }

  @media (forced-colors: active) {
    .swatch {
      border: 1px solid CanvasText;
      forced-color-adjust: none;
    }

    /* Backgrounds are gone, so the current item has a ring, also with the mouse. The check marks the picked color. */
    .item:focus,
    .swatch:focus {
      outline: 2px solid Highlight;
      outline-offset: 2px;
    }

    .line {
      background: CanvasText;
    }
  }
</style>
