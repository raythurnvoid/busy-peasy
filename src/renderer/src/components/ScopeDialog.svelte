<script lang="ts">
  import type { Scope } from '../../../shared/api'

  // Google's question before a change to one event of the user's own repeating event. The first choice is checked.
  let {
    kind,
    choices,
    eventTitle,
    guests = false,
    onanswer
  }: {
    kind: 'edit' | 'delete'
    // One choice still needs confirmation for a split or a missing rule.
    choices: Scope[]
    eventTitle?: string
    // The series has guests: a split also invites them again.
    guests?: boolean
    // null: Cancel, nothing changes.
    onanswer: (scope: Scope | null) => void
  } = $props()

  const LABELS: Record<Scope, string> = {
    event: 'This event',
    following: 'This and following events',
    series: 'All events'
  }

  // svelte-ignore state_referenced_locally
  let picked = $state(choices[0])
  let dialog: HTMLDialogElement | undefined = $state()

  // Differs from Google (plan D-2): a split ends the series and makes a new one, so say it cannot be undone.
  const note = $derived(
    kind === 'delete'
      ? "This can't be undone."
      : `Ends this series and starts a new one. This can't be undone.${guests ? ' Guests may get an update and a new invitation.' : ''}`
  )

  $effect(() => {
    dialog?.showModal()
    // A late question must not take Enter meant for the calendar.
    dialog?.querySelector<HTMLElement>(eventTitle === undefined ? 'input:checked' : 'h2')?.focus()
  })

  // close() gives focus back to where it was (Save, Delete or the dragged event).
  function answer(scope: Scope | null): void {
    dialog?.close()
    onanswer(scope)
  }
</script>

<!-- Keys stay in this question: the popover or the edit dialog behind it must not act on Esc, Tab or Ctrl+S. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<dialog
  class="pz-panel"
  bind:this={dialog}
  aria-labelledby="scope-title"
  aria-describedby={eventTitle === undefined ? undefined : 'scope-event'}
  onkeydown={(e) => e.stopPropagation()}
  oncancel={(e) => {
    // Esc is Cancel.
    e.preventDefault()
    answer(null)
  }}
>
  <form
    method="dialog"
    onsubmit={(e) => {
      e.preventDefault()
      answer(picked)
    }}
  >
    <h2 id="scope-title" tabindex="-1">
      {kind === 'edit' ? 'Edit recurring event' : 'Delete recurring event'}
    </h2>
    {#if eventTitle !== undefined}
      <p id="scope-event">{eventTitle || '(No title)'}</p>
      {#if choices.length === 1 && choices[0] === 'event'}
        <p>Could not read the repeat rule. This change applies to this event only.</p>
      {/if}
    {/if}
    <!-- Named by the title, so a screen reader says "Edit recurring event, grouping". -->
    <fieldset aria-labelledby="scope-title">
      {#each choices as scope (scope)}
        <label class="choice">
          <input
            type="radio"
            name="scope"
            value={scope}
            aria-describedby={scope === 'following' ? 'scope-note' : undefined}
            bind:group={picked}
          />
          {LABELS[scope]}
        </label>
        {#if scope === 'following'}<p id="scope-note" class="note">{note}</p>{/if}
      {/each}
    </fieldset>
    <div class="buttons">
      <button type="button" class="pill-btn" onclick={() => answer(null)}>Cancel</button>
      <button type="submit" class="filled-btn">OK</button>
    </div>
  </form>
</dialog>

<style>
  dialog {
    width: min(24rem, calc(100vw - 2rem));
    padding: 1.5rem;
    color: var(--on-surface);
    accent-color: var(--primary);
  }

  h2 {
    margin: 0 0 1rem;
    font-size: 1.375rem;
    font-weight: 400;
  }

  #scope-event {
    overflow-wrap: anywhere;
  }

  fieldset {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    margin: 0 0 1.5rem;
    padding: 0;
    border: 0;
  }

  .choice {
    display: flex;
    align-items: center;
    gap: 0.75rem;
  }

  .note {
    margin: -0.5rem 0 0 2rem;
    color: var(--on-surface-variant);
    font-size: 0.875rem;
  }

  .buttons {
    display: flex;
    justify-content: flex-end;
    gap: 0.5rem;
  }
</style>
