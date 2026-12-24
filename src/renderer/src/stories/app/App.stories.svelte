<script module lang="ts">
  import { defineMeta } from '@storybook/svelte-vite'
  import { fakeApi } from '../../../.storybook/fake-api'
  import App from '../../App.svelte'
  import { click } from '../click'
  import { calendar } from '../data'

  // The app remembers the last view.
  const inView = (view: string) => () => localStorage.setItem('view', view)

  /** The main window: top bar, sidebar, and the calendar in one of its four views. */
  const { Story } = defineMeta({
    title: 'Pages/App',
    component: App,
    beforeEach: inView('week'),
    parameters: { layout: 'fullscreen', docs: { story: { height: '760px' } } }
  })
</script>

<Story name="Week" />
<Story name="Day" beforeEach={inView('day')} />
<Story name="Month" beforeEach={inView('month')} />
<Story name="Schedule" beforeEach={inView('schedule')} />
<Story
  name="Search"
  play={async ({ canvas, userEvent }) => {
    await click('Search')({ canvas, userEvent })
    await userEvent.type(canvas.getByRole('textbox', { name: 'Search' }), 'design{Enter}')
  }}
/>
<Story
  name="Search finds nothing"
  play={async ({ canvas, userEvent }) => {
    await click('Search')({ canvas, userEvent })
    await userEvent.type(canvas.getByRole('textbox', { name: 'Search' }), 'golf{Enter}')
  }}
/>
<Story
  name="Deleted event"
  play={async ({ canvas, userEvent }) => {
    await click(/Dentist/)({ canvas, userEvent })
    await click('Delete event')({ canvas, userEvent })
  }}
/>
<Story
  name="Dates that are not synced"
  beforeEach={() => {
    window.api = fakeApi({
      listCalendars: async () => [{ ...calendar, windowEnd: Date.UTC(2026, 11, 1) }],
      listEvents: async () => []
    })
  }}
/>
<!-- Create needs a calendar, so the app shows a message at the bottom. -->
<Story
  name="No accounts"
  beforeEach={() => {
    window.api = fakeApi({
      listAccounts: async () => [],
      listCalendars: async () => [],
      listEvents: async () => []
    })
  }}
  play={click('Create')}
/>
<Story
  name="Update is ready"
  beforeEach={() => {
    window.api = fakeApi({ getUpdate: async () => '1.1.0' })
  }}
/>
