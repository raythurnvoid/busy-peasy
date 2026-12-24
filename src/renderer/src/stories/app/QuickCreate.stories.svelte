<script module lang="ts">
  import { defineMeta } from '@storybook/svelte-vite'
  import { fn } from 'storybook/test'
  import QuickCreate from '../../components/QuickCreate.svelte'
  import { allDayTimes } from '../../lib/time'
  import { click } from '../click'
  import { anchor, calendar, familyCalendar, LONG_TEXT, newInput, outlookCalendar } from '../data'

  /**
   * The small form after a click on free time in the calendar. “More options” opens EventDialog.
   */
  const { Story } = defineMeta({
    title: 'Components/QuickCreate',
    component: QuickCreate,
    args: {
      draft: newInput,
      calendars: [calendar, familyCalendar, outlookCalendar],
      anchor,
      onsave: fn(async () => {}),
      onmore: fn(),
      onclose: fn()
    }
  })
</script>

<Story name="New event" />
<Story
  name="All-day event"
  args={{ draft: { ...newInput, ...allDayTimes('2026-12-24', '2026-12-27') } }}
/>
<Story name="Long title" args={{ draft: { ...newInput, title: LONG_TEXT } }} />
<Story
  name="Save fails"
  args={{
    onsave: async () => {
      throw new Error('The calendar did not answer. Try again.')
    }
  }}
  play={click('Save')}
/>
<Story name="Saving" args={{ onsave: () => new Promise(() => {}) }} play={click('Save')} />
