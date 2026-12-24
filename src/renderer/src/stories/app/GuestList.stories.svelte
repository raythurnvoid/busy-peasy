<script module lang="ts">
  import { defineMeta } from '@storybook/svelte-vite'
  import { fn } from 'storybook/test'
  import GuestList from '../../components/GuestList.svelte'
  import { account, details, LONG_TEXT, manyGuests } from '../data'

  const [host, ...others] = details.guests
  const guests = others.map(({ email, name, optional = false }) => ({ email, name, optional }))

  /** The guest field and the list below it, in EventDialog. */
  const { Story } = defineMeta({
    title: 'Components/GuestList',
    component: GuestList,
    args: {
      guests,
      host,
      own: [account.email],
      accountId: 1,
      onchange: fn()
    }
  })
</script>

<Story name="Guests" />
<Story name="No guests" args={{ guests: [] }} />
<Story
  name="Suggestions"
  args={{ guests: [] }}
  play={async ({ canvas, userEvent }) => userEvent.type(canvas.getByRole('combobox'), 'a')}
/>
<Story
  name="Wrong address"
  args={{ guests: [] }}
  play={async ({ canvas, userEvent }) =>
    userEvent.type(canvas.getByRole('combobox'), 'nobody{Enter}')}
/>
<Story name="Long name" args={{ guests: [{ ...guests[0], name: LONG_TEXT }] }} />
<Story
  name="Full list, 200 guests"
  args={{ guests: manyGuests.map(({ email }) => ({ email, optional: false })) }}
/>
