<script lang="ts">
  import { tick } from 'svelte'
  import { Combobox, ComboboxItem, ComboboxPopover, ComboboxProvider } from 'html-blazing-popovers/svelte/combobox'
  import { searchZones, zoneLabel, zoneList } from '../lib/time'

  // A time zone field like Google's: type a city, zone or country, or browse the whole list.
  let {
    label,
    value = $bindable(),
    at,
    city = true,
    disabled = false
  }: {
    label: string
    // IANA id.
    value: string
    // The moment whose offsets the labels show.
    at: number
    // false: the field shows the picked zone without a city (an Outlook zone, see zoneLabel).
    city?: boolean
    disabled?: boolean
  } = $props()

  let field: HTMLInputElement | undefined
  let text = $state('')
  let focused = $state(false)
  let open = $state(false)
  // The user typed since the field got focus. Before that the whole list shows.
  let typed = $state(false)

  // Built only when the list opens, then again only for another moment.
  const all = $derived(zoneList(at))
  const matches = $derived.by(() => {
    if (!open) return []
    return typed ? searchZones(all, text) : all
  })
  // The picked zone, so the list starts there.
  const start = $derived(matches.find((z) => z.zone === value) ?? matches[0])
  const shown = $derived(focused ? text : zoneLabel(value, at, city))

  // The parent sets the first focus.
  export function focus(): void {
    field?.focus()
  }

  function pick(zone: string): void {
    value = zone
    text = zoneLabel(zone, at, city)
    typed = false
    open = false
    // Like Google: typing again replaces the picked name.
    void tick().then(() => field?.select())
  }
</script>

<div class="combo">
  <ComboboxProvider
    value={shown}
    setValue={(value) => {
      text = value
      typed = true
    }}
    {open}
    setOpen={(next) => (open = next)}
    compositeElementInFocusOrder={false}
  >
    <Combobox
      {@attach (el) => {
        field = el
      }}
      autoSelect
      aria-label={label}
      placeholder="Search for a city or country"
      {disabled}
      onfocus={(e) => {
        focused = true
        typed = false
        text = zoneLabel(value, at, city)
        e.currentTarget.select()
      }}
      onclick={() => {
        // The press of the mouse opened the list already. An agent's click has no press.
        open = true
      }}
      onmousedown={(e) => {
        // A second click keeps the marked row.
        if (open && !typed) e.preventDefault()
      }}
      onmouseup={(e) => {
        // A second click would take the selection away, and typing would then add to the old text.
        if (!typed) e.preventDefault()
      }}
      onblur={() => {
        // Unfinished text keeps the last picked zone, like Google.
        focused = false
        open = false
      }}
      onkeydown={(e) => {
        // Enter picks here; it never saves.
        if (e.key === 'Enter') e.preventDefault()
      }}
    />
    <!-- tabindex: Tab does not stop at a list that scrolls. -->
    <ComboboxPopover gutter={4} sameWidth blurOnHoverEnd={false} class="list-card pz-panel" aria-label={label} tabindex={-1}>
      {#each matches as option (option.zone)}
        <ComboboxItem
          aria-label={option.country ? `${option.label}, ${option.country}` : option.label}
          aria-selected={option.zone === value}
          data-autofocus={option === start}
          onclick={() => pick(option.zone)}
        >
          <span class="names">
            <span>{option.label}</span>
            {#if option.country}<span class="sub">{option.country}</span>{/if}
          </span>
          {#if option.zone === value}<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z" /></svg>{/if}
        </ComboboxItem>
      {:else}
        <ComboboxItem disabled>No matches found</ComboboxItem>
      {/each}
    </ComboboxPopover>
  </ComboboxProvider>
</div>

<style>
  .combo {
    display: flex;
    flex-direction: column;
  }

  .combo :global(input) {
    padding: 0.5rem 0.75rem;
    border: 1px solid var(--outline);
    border-radius: var(--radius);
    background: var(--surface);
    color: inherit;
    font: inherit;
  }

  .combo :global(input:disabled) {
    opacity: 0.38;
  }

  .names {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .sub {
    color: var(--on-surface-variant);
    font-size: 0.75rem;
  }
</style>
