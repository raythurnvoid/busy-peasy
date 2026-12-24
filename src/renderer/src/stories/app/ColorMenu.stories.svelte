<script module lang="ts">
  import { defineMeta } from '@storybook/svelte-vite'
  import { fn } from 'storybook/test'
  import ColorMenu from '../../components/ColorMenu.svelte'
  import {
    account,
    anchor,
    calendar,
    event,
    familyCalendar,
    invite,
    outlookAccount,
    outlookCalendar,
    ownColor
  } from '../data'

  /** The menu of a right-click on an event: delete it, or pick its color. */
  const { Story } = defineMeta({
    title: 'Components/ColorMenu',
    component: ColorMenu,
    args: {
      event,
      calendar,
      account,
      anchor,
      onclose: fn(),
      ondelete: fn(),
      onpick: fn(),
      onsignin: fn()
    }
  })
</script>

<Story name="Calendar color" />
<Story name="Own color" args={{ event: { ...event, ...ownColor } }} />
<Story name="Invite" args={{ event: invite }} />
<Story
  name="Outlook invite"
  args={{ event: invite, calendar: outlookCalendar, account: outlookAccount }}
/>
<Story name="Invite in a second calendar" args={{ event: invite, calendar: familyCalendar }} />
<Story name="Canceled event" args={{ event: { ...invite, cancelled: true } }} />
<Story name="Sign in to see all colors" args={{ calendar: { ...calendar, labelsRead: false } }} />
