<script lang="ts">
  import type { Provider } from '../../../shared/api'

  // Asked before guests of a meeting the user organizes get email, like Google. Outlook always emails the guests,
  // so there the only choice is to go on or not.
  let {
    provider,
    kind = 'move',
    eventTitle,
    onretry,
    onanswer
  }: {
    provider: Provider
    eventTitle?: string
    onretry?: () => void
    // move: new times from a drag. invite / update / cancel: a save in the edit dialog. delete: the event goes.
    kind?: 'move' | 'invite' | 'update' | 'cancel' | 'delete'
    // true: send. false: do not send (Google only). null: back, nothing changes.
    onanswer: (notify: boolean | null) => void
  } = $props()

  // Google's titles; ours for Outlook (Outlook web's words not checked).
  const TEXTS = {
    move: ['Would you like to send update emails to existing Google Calendar guests?', 'Guests will get an update', 'Outlook emails the new time to all guests.'],
    invite: ['Would you like to send invitation emails to Google Calendar guests?', 'Guests will get an invitation', 'Outlook emails an invitation to new guests.'],
    update: ['Would you like to send update emails to existing Google Calendar guests?', 'Guests will get an update', 'Outlook emails the changes to all guests.'],
    cancel: [
      'Would you like to send cancellation emails to removed Google Calendar guests?',
      'Removed guests will get a cancellation',
      'Outlook emails a cancellation to removed guests.'
    ],
    delete: ['Would you like to send cancellation emails to Google Calendar guests?', 'Guests will get a cancellation', 'Outlook emails a cancellation to all guests.']
  }
  const [google, title, text] = $derived(TEXTS[kind])

  let dialog: HTMLDialogElement | undefined = $state()
  let send: HTMLButtonElement | undefined = $state()

  $effect(() => {
    dialog?.showModal()
    // Keep Send for a direct form save. A calendar question may arrive after a wait.
    if (eventTitle === undefined) send?.focus()
    else dialog?.querySelector('h2')?.focus()
  })

  // close() gives focus back to where it was (the Save or Delete button).
  function answer(notify: boolean | null): void {
    dialog?.close()
    onanswer(notify)
  }
</script>

<!-- Keys stay in this question: the popover or the edit dialog behind it must not act on Esc, Tab or Ctrl+S. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<dialog
  class="pz-panel"
  bind:this={dialog}
  aria-labelledby="send-updates-title"
  aria-describedby={eventTitle === undefined ? undefined : 'send-event'}
  onkeydown={(e) => e.stopPropagation()}
  oncancel={(e) => {
    // Esc is Cancel (Back to editing).
    e.preventDefault()
    answer(null)
  }}
>
  <h2 id="send-updates-title" tabindex="-1">
    {onretry ? 'Could not check the guests' : provider === 'google' ? google : title}
  </h2>
  {#if eventTitle !== undefined}<p id="send-event">{eventTitle || '(No title)'}</p>{/if}
  {#if onretry}
    <p>Nothing changed. Try again or cancel.</p>
  {:else if provider !== 'google'}
    <p>{text}</p>
  {/if}
  <div class="buttons">
    <button type="button" class="pill-btn" onclick={() => answer(null)}>
      {kind === 'move' || kind === 'delete' ? 'Cancel' : 'Back to editing'}
    </button>
    {#if onretry}
      <button
        type="button"
        class="filled-btn"
        onclick={() => {
          const retry = onretry
          answer(null)
          retry?.()
        }}>Retry</button
      >
    {:else}
      {#if provider === 'google'}
        <button type="button" class="pill-btn" onclick={() => answer(false)}>Do not send</button>
      {/if}
      <button bind:this={send} type="button" class="filled-btn" onclick={() => answer(true)}
        >Send</button
      >
    {/if}
  </div>
</dialog>

<style>
  dialog {
    width: min(28rem, calc(100vw - 2rem));
    padding: 1.5rem;
    color: var(--on-surface);
  }

  /* A whole question, so the reading face, not Cinzel caps. */
  h2 {
    margin: 0 0 1rem;
    font-family: var(--font);
    font-size-adjust: inherit;
    font-size: 1.125rem;
    font-weight: 500;
    letter-spacing: normal;
  }

  p {
    margin: 0 0 1rem;
    overflow-wrap: anywhere;
    color: var(--on-surface-variant);
  }

  .buttons {
    display: flex;
    justify-content: flex-end;
    gap: 0.5rem;
  }
</style>
