<script lang="ts">
  import { SvelteSet } from 'svelte/reactivity'
  import type { Account, Calendar, Provider } from '../../../shared/api'
  import { labelsHint } from '../../../shared/events'
  import { formats } from '../lib/settings.svelte'
  import { errorMessage, signIn } from '../lib/sign-in.svelte'
  import MiniMonth from './MiniMonth.svelte'

  let {
    accounts,
    calendars,
    anchor,
    weekStart,
    onpick,
    oncreate
  }: {
    accounts: Account[]
    calendars: Calendar[]
    anchor: Date
    weekStart: number
    onpick: (day: Date) => void
    oncreate: () => void
  } = $props()

  const PROVIDER_NAMES = { outlook: 'Microsoft 365', google: 'Google' }
  const current = $derived(signIn.current)
  let actionError = $state<{ id: number; message: string } | null>(null)
  const removing = new SvelteSet<number>()
  let side: HTMLDivElement

  async function remove(account: Account): Promise<void> {
    if (removing.has(account.id)) return
    actionError = null
    removing.add(account.id)
    try {
      if (await window.api.removeAccount(account.id)) {
        side.querySelector<HTMLButtonElement>(`[data-add="${account.provider}"]`)?.focus()
      }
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

{#snippet signInButton(provider: Provider, id?: number)}
  {@const here = current?.provider === provider && current.accountId === id}
  <div {@attach here ? reveal : undefined}>
    <button
      class="pill-btn"
      class:small={id !== undefined}
      class:add={id === undefined}
      data-add={id === undefined ? provider : undefined}
      onclick={() => window.api.startSignIn(provider, id)}
      >{id === undefined ? `Add ${PROVIDER_NAMES[provider]} account` : 'Sign in'}</button
    >
    {#if here && current}
      {#if current.error}
        <div class="status extra warn" role="alert">{current.error}</div>
      {:else if provider === 'outlook'}
        <div class="status extra" role="status">Continue in the Microsoft window.</div>
      {:else}
        <div class="status extra" role="status">
          Continue in your browser. <button
            class="link-btn"
            onclick={() => window.api.cancelSignIn()}>Cancel</button
          >
        </div>
      {/if}
    {/if}
  </div>
{/snippet}

<div class="side" bind:this={side}>
  <!-- The view's one primary button, in the Palazzo deep orange. -->
  <button class="filled-btn create" title="Create event (c)" onclick={oncreate}>
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6z" /></svg>
    Create
  </button>
  <MiniMonth selected={anchor} {weekStart} {onpick} />

  {#each accounts as account (account.id)}
    <!-- A signed-out account is a red box, so it stands out without a banner over the calendar. -->
    <section class="account" class:out={account.status === 'needs-sign-in'} aria-label="{PROVIDER_NAMES[account.provider]} account {account.email}">
      <div class="account-head">
        <div class="email" title={account.email}>{account.email}</div>
        <div class="status" class:warn={account.status === 'needs-sign-in' || account.status === 'error' || stale(account)} title={account.lastError ?? ''}>
          {#if account.status === 'needs-sign-in'}
            <svg class="warn-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M1 21h22L12 2zm12-3h-2v-2h2zm0-4h-2v-4h2z" /></svg>
          {/if}
          {PROVIDER_NAMES[account.provider]} · {statusText(account)}
        </div>
        {#if account.status === 'needs-sign-in'}
          <div class="status warn">Its events may be out of date.</div>
          {@render signInButton(account.provider, account.id)}
        {:else if current?.accountId === account.id || calendars.some((c) => c.accountId === account.id && labelsHint(c, account))}
          {#if current?.accountId !== account.id}
            <div class="status">Sign in again to see all event colors.</div>
          {/if}
          {@render signInButton(account.provider, account.id)}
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
            onchange={(e) => window.api.setCalendarVisible(calendar.id, e.currentTarget.checked)}
          />
          <span title={calendar.name}>{calendar.name}</span>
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
    <p class="hint">Connect your calendars</p>
  {/each}

  {@render signInButton('outlook')}
  {@render signInButton('google')}
</div>

<style>
  .side {
    padding: 0.5rem 1rem;
    overflow-y: auto;
  }

  .create {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    height: 3.5rem;
    margin-bottom: 1rem;
    padding: 0 1.5rem 0 1rem;
    font-size: 12.5px;
  }

  .create svg {
    width: 1.5rem;
    height: 1.5rem;
    fill: currentColor;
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

  .hint {
    color: var(--on-surface-variant);
  }

  /* Long Cinzel caps labels ("Add Microsoft 365 account"): smaller and tighter, so they fit the sidebar. */
  .add {
    display: block;
    width: 100%;
    margin-top: 0.5rem;
    padding: 0 0.5rem;
    font-size: 10.5px;
    letter-spacing: 0.05em;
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
    color: var(--primary);
  }
</style>
