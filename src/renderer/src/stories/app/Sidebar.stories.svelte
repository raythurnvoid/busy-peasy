<script module lang="ts">
  import type { ComponentProps } from 'svelte'
  import { defineMeta } from '@storybook/svelte-vite'
  import { fn } from 'storybook/test'
  import { fakeApi } from '../../../.storybook/fake-api'
  import type { SignIn } from '../../../../shared/api'
  import Sidebar from '../../components/Sidebar.svelte'
  import { signIn } from '../../lib/sign-in.svelte'
  import { click } from '../click'
  import {
    account,
    accounts,
    calendar,
    calendars,
    familyCalendar,
    LONG_EMAIL,
    LONG_TEXT,
    NOW,
    today
  } from '../data'

  // The sign-in is not a prop: the sidebar reads it from lib/sign-in.
  const signingIn = (current: SignIn) => () => {
    signIn.current = current
    return () => {
      signIn.current = null
    }
  }

  /**
   * The left side of the main window: Create, the small month, the accounts and their calendars.
   */
  const { Story } = defineMeta({
    title: 'Components/Sidebar',
    component: Sidebar,
    args: {
      accounts,
      accountsLoaded: true,
      calendars,
      anchor: today,
      weekStart: 1,
      onpick: fn(),
      oncreate: fn(),
      onsettings: fn()
    },
    parameters: { docs: { story: { height: '700px' } } }
  })
</script>

<!-- As wide and high as in the app. -->
{#snippet template(args: ComponentProps<typeof Sidebar>)}
  <aside
    style="display: grid; grid-template-rows: minmax(0, 1fr) auto; width: 16rem; height: 100%; padding-top: 1rem"
  >
    <Sidebar {...args} />
  </aside>
{/snippet}

<Story name="Two accounts" {template} />
<Story
  name="Calendar switched off"
  args={{ accounts: [account], calendars: [calendar, { ...familyCalendar, visible: false }] }}
  {template}
/>
<Story name="No accounts" args={{ accounts: [], calendars: [] }} {template} />
<Story
  name="Accounts not loaded yet"
  args={{ accounts: [], accountsLoaded: false, calendars: [] }}
  {template}
/>
<Story name="Syncing" args={{ accounts: [{ ...account, status: 'syncing' }] }} {template} />
<Story
  name="Signed out"
  args={{ accounts: [{ ...account, status: 'needs-sign-in' }] }}
  {template}
/>
<Story
  name="Sync failed"
  args={{ accounts: [{ ...account, status: 'error', lastError: 'You are offline.' }] }}
  {template}
/>
<Story
  name="Not synced for an hour"
  args={{ accounts: [{ ...account, lastSyncAt: NOW - 3600_000 }] }}
  {template}
/>
<Story
  name="Sign in to see all colors"
  args={{ accounts: [account], calendars: [{ ...calendar, labelsRead: false }] }}
  {template}
/>
<Story name="Add account" play={click('Add account')} {template} />
<Story
  name="Sign-in runs"
  beforeEach={signingIn({ provider: 'google', reveal: false })}
  {template}
/>
<Story
  name="Outlook sign-in runs"
  beforeEach={signingIn({ provider: 'outlook', reveal: false })}
  {template}
/>
<Story
  name="Sign-in failed"
  args={{ accounts: [{ ...account, status: 'needs-sign-in' }] }}
  beforeEach={signingIn({
    provider: 'google',
    accountId: 1,
    reveal: false,
    error: 'The sign-in took too long.'
  })}
  {template}
/>
<Story
  name="Removing an account"
  beforeEach={() => {
    window.api = fakeApi({ removeAccount: () => new Promise(() => {}) })
  }}
  args={{ accounts: [account] }}
  play={click('Remove account')}
  {template}
/>
<Story
  name="Remove fails"
  args={{ accounts: [account] }}
  beforeEach={() => {
    window.api = fakeApi({
      removeAccount: async () => {
        throw new Error('Could not remove the account.')
      }
    })
  }}
  play={click('Remove account')}
  {template}
/>
<Story
  name="Long names"
  args={{
    accounts: [{ ...account, email: LONG_EMAIL }],
    calendars: [{ ...calendar, name: LONG_TEXT }]
  }}
  {template}
/>
