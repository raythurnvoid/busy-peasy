<script lang="ts" generics="T extends string | number | boolean | null">
  import {
    Select,
    SelectItem,
    SelectLabel,
    SelectPopover,
    SelectProvider
  } from 'html-blazing-popovers/svelte/select'
  import type { Snippet } from 'svelte'
  import { cutText, tip } from '../lib/tip'

  // A dropdown. Its size and padding come from where it is used (.select).
  let {
    label,
    showLabel = false,
    value = $bindable(),
    options,
    icon,
    gutter = 4,
    disabled = false,
    'aria-describedby': describedby
  }: {
    label: string
    // false: the label is only for screen readers and agents.
    showLabel?: boolean
    // Set only when the user picks another option.
    value: T
    options: { value: T; label: string }[]
    // Before the text of an option, in the field and in the list.
    icon?: Snippet<[value: T]>
    // Pixels between the field and its list.
    gutter?: number
    disabled?: boolean
    'aria-describedby'?: string
  } = $props()

  let open = $state(false)

  // The library's values are texts.
  const key = (value: T): string => String(value ?? '')
  const picked = $derived(options.find((o) => o.value === value))

  function pick(next: string): void {
    const option = options.find((o) => key(o.value) === next)
    if (option && option !== picked) value = option.value
  }

  // Shift+Tab closes the list and stays on the field. The library leaves the list open.
  function onkeydown(e: KeyboardEvent): void {
    if (e.key !== 'Tab' || !e.shiftKey) return
    e.preventDefault()
    open = false
  }

  const cut = tip((el) => cutText(el.firstElementChild as HTMLElement))
</script>

{#snippet content(option: { value: T; label: string })}
  <span class="content">{@render icon?.(option.value)}<span class="text">{option.label}</span></span
  >
{/snippet}

<SelectProvider value={key(value)} setValue={pick} {open} setOpen={(next) => (open = next)}>
  {#if showLabel}<SelectLabel>{label}</SelectLabel>{/if}
  <!-- typeahead: a key never changes the value of a closed field. -->
  <Select
    typeahead={false}
    {disabled}
    aria-label={showLabel ? undefined : label}
    aria-describedby={describedby}
  >
    {#snippet render(props)}
      <button type="button" {...props} class="select" {@attach cut}
        >{#if picked}{@render content(picked)}{/if}</button
      >
    {/snippet}
  </Select>
  <!-- unmountOnHide: an event with five reminders has almost 500 rows. -->
  <SelectPopover
    {gutter}
    unmountOnHide
    class="list-card pz-panel"
    aria-label={showLabel ? undefined : label}
    {onkeydown}
  >
    {#each options as option (option.value)}
      <!-- data-value: agents can fill the field with it too (lib/agent.ts). -->
      <SelectItem value={key(option.value)} data-value={key(option.value)} {@attach cut}>
        {@render content(option)}
        {#if option === picked}<svg viewBox="0 0 24 24" aria-hidden="true"
            ><path d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z" /></svg
          >{/if}
      </SelectItem>
    {/each}
  </SelectPopover>
</SelectProvider>

<style>
  .select {
    display: inline-flex;
    align-items: center;
    gap: 0.5em;
    min-width: 0;
    max-width: 100%;
    border: 1px solid var(--outline);
    border-radius: var(--radius);
    background: var(--surface);
    color: var(--on-surface);
    font: inherit;
  }

  .select::after {
    content: counter(arrow, disclosure-open) / '';
    margin-left: auto;
  }

  .select:disabled {
    color: color-mix(in lab, currentColor 50%, transparent);
  }

  .content {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    min-width: 0;
  }

  .text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
