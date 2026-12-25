<script module lang="ts">
  import { defineMeta } from '@storybook/svelte-vite'
  import SelectField from '../../components/SelectField.svelte'
  import { click } from '../click'
  import { LONG_TEXT } from '../data'

  /** The dropdown of all forms and of the alarm. Each place gives it its size. */
  const { Story } = defineMeta({
    title: 'Components/SelectField',
    component: SelectField,
    args: {
      label: 'Reminder unit',
      value: 60,
      options: [
        { value: 1, label: 'minutes' },
        { value: 60, label: 'hours' },
        { value: 1440, label: 'days' }
      ]
    }
  })
</script>

<Story name="Closed" />
<Story name="Open list" play={click('Reminder unit', 'combobox')} />
<Story name="With a label" args={{ showLabel: true }} />
<Story
  name="Long names"
  args={{ value: 1, options: [1, 2].map((value) => ({ value, label: `${value} ${LONG_TEXT}` })) }}
  play={click('Reminder unit', 'combobox')}
/>
<Story
  name="Long list"
  args={{ options: Array.from({ length: 96 }, (_, i) => ({ value: i, label: `${i} minutes` })) }}
  play={click('Reminder unit', 'combobox')}
/>
<Story name="Disabled" args={{ disabled: true }} />
