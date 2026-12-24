<script module lang="ts">
  import { defineMeta } from '@storybook/svelte-vite'
  import ZonePicker from '../../components/ZonePicker.svelte'
  import { click } from '../click'
  import { NOW } from '../data'

  /** A field to find a time zone: type a city, zone or country, or open the whole list. */
  const { Story } = defineMeta({
    title: 'Components/ZonePicker',
    component: ZonePicker,
    args: { id: 'zone', label: 'Time zone', value: 'Europe/Lisbon', at: NOW }
  })
</script>

<Story name="Closed" />
<Story name="Open list" play={click('Time zone', 'combobox')} />
<Story
  name="Search"
  play={async ({ canvas, userEvent }) => {
    await userEvent.clear(canvas.getByRole('combobox'))
    await userEvent.type(canvas.getByRole('combobox'), 'tok')
  }}
/>
<Story
  name="No match"
  play={async ({ canvas, userEvent }) => {
    await userEvent.clear(canvas.getByRole('combobox'))
    await userEvent.type(canvas.getByRole('combobox'), 'xyz')
  }}
/>
<Story name="Outlook zone, with no city" args={{ city: false }} />
<Story name="Disabled" args={{ disabled: true }} />
