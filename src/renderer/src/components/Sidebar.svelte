<script lang="ts">
  import { SvelteSet } from 'svelte/reactivity'
  import type { Account, Calendar, Provider } from '../../../shared/api'
  import { labelsHint } from '../../../shared/events'
  import { formats } from '../lib/settings.svelte'
  import { errorMessage, signIn } from '../lib/sign-in.svelte'
  import { cutTip, tip } from '../lib/tip'
  import MiniMonth from './MiniMonth.svelte'

  let {
    accounts,
    accountsLoaded,
    calendars,
    anchor,
    weekStart,
    onpick,
    oncreate,
    onsettings,
    onerror,
    gear = $bindable()
  }: {
    accounts: Account[]
    accountsLoaded: boolean
    calendars: Calendar[]
    anchor: Date
    weekStart: number
    onpick: (day: Date) => void
    oncreate: () => void
    onsettings: () => void
    onerror: (text: string) => void
    gear?: HTMLButtonElement
  } = $props()

  const PROVIDER_NAMES = { outlook: 'Microsoft 365', google: 'Google' }
  const current = $derived(signIn.current)
  let actionError = $state<{ id: number; message: string } | null>(null)
  const removing = new SvelteSet<number>()
  let add: HTMLButtonElement
  let adding = $state(false)
  let dialog: HTMLDialogElement | undefined = $state()

  $effect(() => {
    dialog?.showModal()
  })

  function connect(provider: Provider): void {
    dialog?.close()
    // Not the wide button: the first account takes its place.
    add.focus()
    void window.api.startSignIn(provider)
  }

  // Cancel and Dismiss go away with their message, so the focus moves to + or Sign in.
  function stop(e: MouseEvent & { currentTarget: HTMLElement }): void {
    e.currentTarget
      .closest('.status')
      ?.parentElement?.querySelector<HTMLButtonElement>('.pill-btn')
      ?.focus()
    void window.api.cancelSignIn()
  }

  async function remove(account: Account): Promise<void> {
    if (removing.has(account.id)) return
    actionError = null
    removing.add(account.id)
    const button = document.activeElement
    try {
      // The focus goes away with the button. But it stays in a field where the user types by now.
      if ((await window.api.removeAccount(account.id)) && [button, document.body].includes(document.activeElement as HTMLElement))
        add.focus()
    } catch (e) {
      actionError = { id: account.id, message: errorMessage(e) }
    } finally {
      removing.delete(account.id)
    }
  }

  function reveal(node: HTMLElement): void {
    if (current?.reveal || current?.error) node.scrollIntoView({ block: 'nearest' })
  }

  async function retry(id: number): Promise<void> {
    actionError = null
    try {
      await window.api.syncNow()
    } catch (e) {
      actionError = { id, message: errorMessage(e) }
    }
  }

  // Same limit as STALE_AFTER in src/main/db/reminders.ts.
  const STALE = 15 * 60_000

  // Accounts re-render after every sync attempt (at least every 2 min), so Date.now() here stays fresh enough.
  const stale = (account: Account): boolean =>
    account.status !== 'needs-sign-in' && account.lastSyncAt !== null && Date.now() - account.lastSyncAt > STALE

  function statusText(account: Account): string {
    if (account.status === 'syncing') return 'Syncing…'
    if (account.status === 'needs-sign-in') return 'Signed out'
    if (account.status === 'error') return 'Sync failed'
    if (!account.lastSyncAt) return ''
    return (stale(account) ? 'Not synced since ' : 'Synced ') + formats.time.format(account.lastSyncAt)
  }
</script>

{#snippet progress()}
  {#if current?.error}
    <div class="status extra warn" role="alert">
      {current.error} <button class="link-btn" onclick={stop}>Dismiss</button>
    </div>
  {:else if current?.provider === 'outlook'}
    <div class="status extra" role="status">Continue in the Microsoft window.</div>
  {:else}
    <div class="status extra" role="status">
      Continue in your browser. <button class="link-btn" onclick={stop}>Cancel</button>
    </div>
  {/if}
{/snippet}

{#snippet signInButton(account: Account)}
  {@const here = current?.accountId === account.id}
  <div {@attach here ? reveal : undefined}>
    <button
      class="pill-btn small"
      onclick={() => window.api.startSignIn(account.provider, account.id)}>Sign in</button
    >
    {#if here}
      {@render progress()}
    {/if}
  </div>
{/snippet}

{#if adding}
  <dialog
    class="pz-panel"
    bind:this={dialog}
    aria-labelledby="add-title"
    onclose={() => (adding = false)}
  >
    <div class="row">
      <h2 id="add-title">Add account</h2>
      <button
        class="icon-btn"
        aria-label="Close"
        {@attach tip('Close', 'Esc')}
        onclick={() => dialog?.close()}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"
          ><path
            d="M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4l5.6 5.6L5 17.6 6.4 19l5.6-5.6 5.6 5.6 1.4-1.4-5.6-5.6z"
          /></svg
        >
      </button>
    </div>
    <!-- svelte-ignore a11y_autofocus -->
    <button class="pill-btn" autofocus onclick={() => connect('google')}>Google</button>
    <button class="pill-btn" onclick={() => connect('outlook')}>Microsoft 365</button>
  </dialog>
{/if}

<div class="side">
  <!-- The view's one primary button, in the Palazzo deep orange. -->
  <button class="filled-btn create" {@attach tip('Create event', 'C')} onclick={oncreate}>
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6z" /></svg>
    Create
  </button>
  <MiniMonth selected={anchor} {weekStart} {onpick} />

  {#each accounts as account (account.id)}
    <!-- A signed-out account is a red box, so it stands out without a banner over the calendar. -->
    <section class="account" class:out={account.status === 'needs-sign-in'} aria-label="{PROVIDER_NAMES[account.provider]} account {account.email}">
      <div class="account-head">
        <div class="email" {@attach cutTip}>{account.email}</div>
        <div class="status" class:warn={account.status === 'needs-sign-in' || account.status === 'error' || stale(account)} aria-description={account.lastError} {@attach tip(account.lastError, undefined, { placement: 'right' })}>
          {#if account.status === 'needs-sign-in'}
            <svg class="warn-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M1 21h22L12 2zm12-3h-2v-2h2zm0-4h-2v-4h2z" /></svg>
          {/if}
          {PROVIDER_NAMES[account.provider]} · {statusText(account)}
        </div>
        {#if account.status === 'needs-sign-in'}
          <div class="status warn">Its events may be out of date.</div>
          {@render signInButton(account)}
        {:else if current?.accountId === account.id || calendars.some((c) => c.accountId === account.id && labelsHint(c, account))}
          {#if current?.accountId !== account.id}
            <div class="status">Sign in again to see all event colors.</div>
          {/if}
          {@render signInButton(account)}
        {:else if account.status === 'error'}
          <button class="pill-btn small" onclick={() => retry(account.id)}>Retry</button>
        {/if}
      </div>
      {#each calendars.filter((c) => c.accountId === account.id) as calendar (calendar.id)}
        <label class="calendar">
          <input
            type="checkbox"
            checked={calendar.visible}
            style:--c={calendar.color}
            onchange={async (e) => {
              const box = e.currentTarget
              const show = box.checked
              try {
                await window.api.setCalendarVisible(calendar.id, show)
              } catch (e) {
                // Nothing changed in the stored calendar, so Svelte does not set the check mark back.
                box.checked = calendar.visible
                onerror(`Could not ${show ? 'show' : 'hide'} "${calendar.name}". ${errorMessage(e)}`)
              }
            }}
          />
          <span {@attach cutTip}>{calendar.name}</span>
        </label>
      {/each}
      <button
        class="link-btn"
        aria-disabled={removing.has(account.id)}
        onclick={() => remove(account)}>Remove account</button
      >
      {#if actionError?.id === account.id}
        <div class="status warn" role="alert">{actionError.message}</div>
      {/if}
    </section>
  {:else}
    {#if accountsLoaded}
      <button
        class="pill-btn first"
        aria-label="Add account with Google or Microsoft 365"
        aria-haspopup="dialog"
        onclick={() => (adding = true)}>Add account</button
      >
    {/if}
  {/each}
</div>

<div class="bottom">
  <div class="pz-ornament pz-moulding" aria-hidden="true"></div>
  <div class="tools">
    {#if current && current.accountId === undefined}
      {@render progress()}
    {/if}
    <button
      id="add-account"
      bind:this={add}
      class="pill-btn"
      aria-label="Add account"
      {@attach tip('Add account')}
      aria-haspopup="dialog"
      onclick={() => (adding = true)}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true"
        ><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6z" /></svg
      >
    </button>
    <button
      bind:this={gear}
      class="pill-btn"
      aria-label="Settings"
      {@attach tip('Settings', 'S')}
      onclick={onsettings}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true"
        ><path
          d="M19.4 13a7.6 7.6 0 0 0 0-2l2.1-1.6-2-3.5-2.5 1a7.4 7.4 0 0 0-1.7-1L14.9 3h-4l-.4 2.9a7.4 7.4 0 0 0-1.7 1l-2.5-1-2 3.5L6.4 11a7.6 7.6 0 0 0 0 2l-2.1 1.6 2 3.5 2.5-1a7.4 7.4 0 0 0 1.7 1l.4 2.9h4l.4-2.9a7.4 7.4 0 0 0 1.7-1l2.5 1 2-3.5zM12.9 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7"
        /></svg
      >
    </button>
  </div>
</div>

<style>
  .side {
    /* Create starts level with the calendar panel. The 4px keep its focus ring visible. */
    margin-top: -0.25rem;
    padding: 0.25rem 1rem 0.5rem;
    overflow-y: auto;
    scrollbar-width: thin;
    scrollbar-color: var(--outline) transparent;
    /* The list fades out above the bottom bar. The second layer keeps the scrollbar solid. */
    mask:
      linear-gradient(#000 calc(100% - 1.5rem), transparent),
      linear-gradient(#000 0 0) right / 1rem no-repeat;
    scroll-padding-block: 0.25rem 1.5rem;
  }

  .create {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    height: 2.5rem;
    margin-bottom: 0.75rem;
    padding: 0 1rem 0 0.75rem;
  }

  .create svg {
    width: 1.25rem;
    height: 1.25rem;
    fill: currentColor;
  }

  /* Always visible. The moulding and the bottom edge match the calendar panel. */
  .bottom {
    margin: 0.5rem 1rem 1rem;
  }

  .pz-moulding {
    margin-bottom: 0.375rem;
  }

  .tools {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 0.5rem;
  }

  .tools .pill-btn {
    display: grid;
    place-items: center;
    color: var(--on-surface-variant);
  }

  .tools svg {
    width: 1.5rem;
    height: 1.5rem;
    fill: currentColor;
  }

  /* The message of a new sign-in, above both buttons. */
  .tools .status {
    grid-column: 1 / -1;
    margin: 0;
  }

  .row {
    display: flex;
    align-items: center;
  }

  dialog {
    width: min(20rem, calc(100vw - 2rem));
    padding: 1rem 1.5rem 1.5rem;
    color: var(--on-surface);
  }

  h2 {
    margin: 0 auto 0 0;
    font-size: 1.375rem;
    font-weight: 400;
  }

  dialog .pill-btn {
    display: block;
    width: 100%;
    margin-top: 0.75rem;
  }

  .first {
    width: 100%;
    margin-bottom: 1rem;
  }

  .account {
    margin-bottom: 1rem;
  }

  .account.out {
    margin-inline: -0.5rem;
    padding: 0.5rem;
    border: 1px solid color-mix(in oklab, var(--danger) 35%, var(--line));
    border-radius: var(--radius);
    background: var(--danger-wash);
  }

  /* Its calendars may be out of date. */
  .out .calendar {
    opacity: 0.6;
  }

  .warn-icon {
    width: 0.875rem;
    height: 0.875rem;
    margin-right: 0.25rem;
    vertical-align: -2px;
    fill: currentColor;
  }

  .account-head {
    margin-bottom: 0.25rem;
  }

  .email {
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .status {
    font-size: 0.8125rem;
    color: var(--on-surface-variant);
  }

  .status.warn {
    color: var(--error);
  }

  .calendar {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    height: 2rem;
    cursor: pointer;
  }

  .calendar span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .calendar input {
    flex-shrink: 0;
    width: 1.125rem;
    height: 1.125rem;
    margin: 0 0 0 0.25rem;
    accent-color: var(--c);
  }

  .small {
    height: 2rem;
    margin-top: 0.25rem;
    padding: 0 0.75rem;
    font-size: 10.5px;
  }

  .link-btn {
    padding: 0;
    border: 0;
    background: none;
    color: var(--on-surface-variant);
    font-size: 0.8125rem;
    text-decoration: underline;
    cursor: pointer;
  }

  .extra {
    margin: 6px 0 2px;
    line-height: 1.3;
  }

  .extra:not(.warn) {
    color: var(--accent-ink);
  }
</style>
