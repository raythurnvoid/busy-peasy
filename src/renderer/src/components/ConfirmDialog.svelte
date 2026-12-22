<script lang="ts">
  import type { AccountQuestion } from '../../../shared/approval'
  import { questionGate } from '../lib/question.svelte'

  let {
    question,
    restart = false,
    onanswer
  }: {
    question?: AccountQuestion
    restart?: boolean
    onanswer: (yes: boolean) => void
  } = $props()

  // svelte-ignore state_referenced_locally
  const gate = questionGate(question ? 'account' : 'discard')
  const save = $derived(question?.kind === 'password')
  const action = $derived(
    save
      ? 'Save password'
      : question
        ? 'Remove account'
        : restart
          ? 'Discard and restart'
          : 'Discard changes'
  )
  let dialog: HTMLDialogElement
  let safe: HTMLButtonElement
  let closing = false

  $effect(() => {
    const previous = document.activeElement
    dialog.showModal()
    safe.focus()
    return () => {
      closing = true
      dialog.close()
      // Main can remove the dialog before close() has returned focus.
      if (previous instanceof HTMLElement && document.activeElement === document.body)
        previous.focus()
      // The signed-out card loses its Sign in button on success.
      if (save && document.activeElement === document.body)
        document
          .querySelector<HTMLButtonElement>('[data-add="outlook"]')
          ?.focus({ preventScroll: true })
    }
  })

  function answer(e: Event, yes: boolean): void {
    if (closing || !gate.allows(e)) return
    // Main closes protected questions after it checks the answer.
    if (!question) {
      closing = true
      dialog.close()
    }
    onanswer(yes)
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<dialog
  class="pz-panel"
  bind:this={dialog}
  role="alertdialog"
  aria-labelledby="question-title"
  aria-describedby="question-text"
  onkeydown={gate.keydown}
  oncancel={(e) => {
    e.preventDefault()
    answer(e, false)
  }}
  onclose={(e) => {
    // Chromium can close on a second Esc without a cancel we can prevent.
    if (closing) return
    if (question) {
      dialog.showModal()
      safe.focus()
    }
    answer(e, false)
  }}
>
  <h2 id="question-title">{restart ? 'Discard changes and restart' : action}?</h2>
  <div id="question-text">
    {#if question}
      <strong>{question.email}</strong>
      {#if save}
        Busy Peasy will save your Microsoft password in encrypted form on this computer and fill it
        in next time.
      {:else}
        Its calendars and reminders will leave Busy Peasy. Nothing is deleted from {question.provider ===
        'outlook'
          ? 'Microsoft'
          : 'Google'}.
      {/if}
    {:else}
      You’ll lose your unsaved changes.
    {/if}
  </div>
  <div class="buttons">
    <button
      class="pill-btn"
      bind:this={safe}
      aria-disabled={!gate.armed}
      onclick={(e) => answer(e, false)}
      >{save ? 'Not now' : question ? 'Cancel' : 'Keep editing'}</button
    >
    <button
      class="filled-btn"
      class:danger={!save}
      aria-disabled={!gate.armed}
      onclick={(e) => answer(e, true)}>{action}</button
    >
  </div>
</dialog>

<style>
  dialog {
    position: fixed;
    inset: 0;
    margin: auto;
    width: min(24rem, calc(100vw - 2rem));
    padding: 1.5rem;
    color: var(--on-surface);
    box-shadow: var(--shadow-float);
  }

  dialog::backdrop {
    background: rgb(30 20 10 / 40%);
  }

  h2 {
    margin: 0 0 1rem;
    font-size: 1.375rem;
    font-weight: 400;
  }

  #question-text {
    font-size: 1rem;
    line-height: 1.35;
    overflow-wrap: anywhere;
    margin-bottom: 1.5rem;
  }

  strong {
    display: block;
    margin-bottom: 0.75rem;
    font-weight: 600;
  }

  .buttons {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 0.5rem;
  }

  button {
    height: 2.5rem;
    padding-inline: 0.75rem;
    letter-spacing: 0.065em;
  }

  .danger {
    background: var(--danger-deep);
  }

  .danger:hover:not(:disabled) {
    background: var(--danger-deep-hover);
  }

  button[aria-disabled='true'] {
    opacity: 0.6;
  }

  @media (forced-colors: active) {
    dialog {
      border: 1px solid CanvasText;
    }
  }
</style>
