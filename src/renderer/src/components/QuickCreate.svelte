<script lang="ts">
  import { onDestroy } from 'svelte'
  import { Popover, PopoverProvider } from 'html-blazing-popovers/svelte/popover'
  import type { Calendar, EventInput } from '../../../shared/api'
  import { formats } from '../lib/settings.svelte'
  import { focusSave } from '../lib/save-focus'
  import { errorMessage } from '../lib/sign-in.svelte'
  import { addDays, fromDateKey } from '../lib/time'
  import SelectField from './SelectField.svelte'

  // Opens on a click in empty grid space. Enter saves; "More options" moves to the full dialog.
  let {
    draft = $bindable(),
    calendars,
    anchor,
    onsave,
    onmore,
    onclose
  }: {
    draft: EventInput
    calendars: Calendar[]
    anchor: DOMRect
    onsave: (input: EventInput) => Promise<void>
    onmore: () => void
    onclose: () => void
  } = $props()

  const when = $derived(
    draft.allDay
      ? formats.day.formatRange(fromDateKey(draft.startDate!), addDays(fromDateKey(draft.endDate!), -1))
      : `${formats.day.format(draft.start)} · ${formats.time.formatRange(draft.start, draft.end)}`
  )
  let saving = $state(false)
  let saveButton: HTMLButtonElement
  let error = $state('')
  let closed = false
  onDestroy(() => (closed = true))

  async function save(): Promise<void> {
    if (saving) return
    const restore = focusSave(saveButton)
    saving = true
    error = ''
    try {
      await onsave({ ...draft, title: draft.title.trim() })
      // Closed while it saved: onclose would close a newer form.
      if (!closed) onclose()
    } catch (e) {
      error = errorMessage(e)
      restore()
    } finally {
      saving = false
    }
  }
</script>

<PopoverProvider placement="right-start" open setOpen={onclose}>
  <Popover
    modal
    slide
    gutter={8}
    class="popover-card pz-panel"
    style="width: 25rem"
    aria-label="New event"
    getAnchorRect={() => anchor}
  >
    <form
      onsubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <div class="fields" inert={saving}>
        <input class="title" placeholder="Add title" aria-label="Title" bind:value={draft.title} />
        <div class="when">{when}</div>
        <SelectField
          label="Calendar"
          bind:value={draft.calendarId}
          options={calendars.map(({ id, name }) => ({ value: id, label: name }))}
        />
      </div>
      {#if error}<p class="error" role="alert">{error}</p>{/if}
      <div class="buttons">
        <button
          type="button"
          class="text-btn"
          aria-disabled={saving}
          onclick={() => {
            // Else the full dialog could save the same event again.
            if (!saving) onmore()
          }}>More options</button
        >
        <button bind:this={saveButton} type="submit" class="filled-btn" aria-disabled={saving}
          >{saving ? 'Saving…' : 'Save'}</button
        >
      </div>
    </form>
  </Popover>
</PopoverProvider>

<style>
  form,
  .fields {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }

  form {
    padding: 1rem 1rem 0;
  }

  .title {
    padding: 0.25rem 0;
    border: 0;
    border-bottom: 1px solid var(--outline);
    background: transparent;
    color: inherit;
    font: inherit;
    font-size: 1.375rem;
  }

  .title:focus {
    outline: none;
    border-bottom: 2px solid var(--accent);
  }

  .when {
    color: var(--on-surface-variant);
  }

  form :global(.select) {
    padding: 0.375rem 0.5rem;
  }

  .error {
    margin: 0;
    color: var(--error);
  }

  .buttons {
    display: flex;
    justify-content: flex-end;
    gap: 0.5rem;
  }
</style>
