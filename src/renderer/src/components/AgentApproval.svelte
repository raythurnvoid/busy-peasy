<script lang="ts">
  import { approvalText, type AccessLevel, type ApprovalRequest } from '../../../shared/approval'
  import { questionGate } from '../lib/question.svelte'

  // Asks the user to allow a new agent or program (main/ipc.ts askApproval). It stays open until the user picks a
  // level: no Not now, and Esc does nothing. Agents must not answer it: main refuses their page input while it is open
  // (main/agent.ts), the buttons take only the user's own click or key (a key once the window has had the focus for
  // APPROVAL_ARM_MS, see mayAnswer), and main checks the answer again (main/ipc.ts).
  let { request, onanswer }: { request: ApprovalRequest; onanswer: (answer: AccessLevel) => void } = $props()

  const text = $derived(approvalText(request))

  let dialog: HTMLDialogElement | undefined = $state()
  let deny: HTMLButtonElement | undefined = $state()
  const gate = questionGate('agent')
  let closing = false

  $effect(() => {
    dialog?.showModal()
    // Deny first: Enter or Space from someone typing elsewhere gives the agent nothing.
    deny?.focus()
    return () => {
      closing = true
      dialog?.close()
    }
  })

  // App.svelte closes the prompt; main checks the answer again.
  function answer(e: Event, value: AccessLevel): void {
    if (gate.allows(e)) onanswer(value)
  }
</script>

<!-- Keys stay in this prompt: the page behind it must not act on Esc, Tab or Ctrl keys. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<dialog
  class="pz-panel"
  bind:this={dialog}
  role="alertdialog"
  aria-labelledby="agent-approval-title"
  aria-describedby="agent-approval-text"
  onkeydown={gate.keydown}
  onclose={() => {
    // Chromium can close a modal dialog on Esc without a cancel it lets us stop. Main still waits: show it again.
    if (closing) return
    dialog?.showModal()
    deny?.focus()
    gate.rearm()
  }}
  oncancel={(e) => {
    // Esc does nothing: the prompt closes only with an answer main takes.
    e.preventDefault()
  }}
>
  <h2 id="agent-approval-title">{text.title}</h2>
  <div id="agent-approval-text">
    {#each text.lines as line (line)}
      <p>{line}</p>
    {/each}
  </div>
  <div class="buttons">
    <button
      bind:this={deny}
      type="button"
      class="filled-btn"
      aria-disabled={!gate.armed}
      onclick={(e) => answer(e, request.upgrade ? 'read' : 'off')}
      >{request.upgrade ? 'Keep read only' : 'Deny'}</button
    >
    {#if request.program}
      <button
        type="button"
        class="pill-btn"
        aria-disabled={!gate.armed}
        onclick={(e) => answer(e, 'calendar')}>Allow</button
      >
    {:else}
      {#if !request.upgrade}
        <button
          type="button"
          class="pill-btn"
          aria-disabled={!gate.armed}
          onclick={(e) => answer(e, 'read')}>Allow read only</button
        >
      {/if}
      <button
        type="button"
        class="pill-btn"
        aria-disabled={!gate.armed}
        onclick={(e) => answer(e, 'full')}>Allow full access</button
      >
    {/if}
  </div>
</dialog>

<style>
  dialog {
    width: min(40rem, calc(100vw - 2rem));
    padding: 1.5rem;
    color: var(--on-surface);
    box-shadow: var(--shadow-float);
  }

  dialog::backdrop {
    background: rgb(30 20 10 / 40%);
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
    color: var(--on-surface-variant);
  }

  .buttons {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 0.5rem;
  }

  /* Until keys answer: the buttons look off (no hover, app.css) but keep the focus. */
  button[aria-disabled='true'] {
    opacity: 0.6;
    cursor: default;
  }

  @media (forced-colors: active) {
    dialog {
      border: 1px solid CanvasText;
    }
  }
</style>
