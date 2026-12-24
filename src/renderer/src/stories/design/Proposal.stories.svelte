<script module lang="ts">
  import { defineMeta } from '@storybook/svelte-vite'
  import DesignPage from './DesignPage.svelte'
  import { amounts, sizeOf, SPACING } from './css-values'

  const { Story } = defineMeta({ title: 'Design/Proposal', tags: ['!autodocs'] })

  const groups = [
    {
      title: 'Spacing',
      text: 'The number in the name is the size in pixels. 0, 4rem and lengths with a minus stay numbers.',
      today: amounts(SPACING).filter(({ size }) => size > 0 && size <= 32),
      steps: {
        '--space-2': '0.125rem',
        '--space-4': '0.25rem',
        '--space-6': '0.375rem',
        '--space-8': '0.5rem',
        '--space-12': '0.75rem',
        '--space-16': '1rem',
        '--space-20': '1.25rem',
        '--space-24': '1.5rem',
        '--space-32': '2rem'
      }
    },
    {
      title: 'Text size',
      text: 'The smallest text goes from 10 to 11 pixels.',
      today: amounts(/^font(-size)?$/),
      steps: {
        '--text-11': '0.6875rem',
        '--text-12': '0.75rem',
        '--text-13': '0.8125rem',
        '--text-14': '0.875rem',
        '--text-16': '1rem',
        '--text-18': '1.125rem',
        '--text-22': '1.375rem'
      }
    },
    {
      title: 'Letter spacing',
      text: 'Only for Cinzel.',
      today: amounts(/^letter-spacing$/, /[\d.]+em/g),
      steps: { '--tracking-title': '0.08em', '--tracking-label': '0.1em' }
    },
    {
      title: 'Height of buttons and fields',
      text: 'Today: every height from 30 to 40 pixels in our CSS.',
      today: amounts(/^(min-)?height$/, /^[\d.]+(rem|px)$/g).filter(
        ({ size }) => size >= 30 && size <= 40
      ),
      steps: { '--control-small': '2.25rem', '--control': '2.5rem' }
    },
    {
      title: 'Layers',
      text: 'What is on top of what (z-index).',
      today: amounts(/^z-index$/, /\d+/g),
      steps: {
        '--layer-raised': '1',
        '--layer-dragged': '2',
        '--layer-backdrop': '10',
        '--layer-popover': '11',
        '--layer-toast': '20'
      }
    },
    {
      title: 'Motion',
      text: 'How long a change takes.',
      today: amounts(/^(transition|animation)$/, /[\d.]+m?s/g),
      steps: { '--motion-fast': '0.15s', '--motion-slow': '0.3s' }
    }
  ]
</script>

<Story name="Proposal">
  <DesignPage
    title="Proposal: names we do not have"
    intro="Today only colors, fonts, corners and one shadow have a name. All other values are numbers in each component. This page shows a possible set of names and what each one would replace."
  >
    <p class="note" role="note">Proposal. The app does not use any name on this page.</p>

    {#each groups as { title, text, today, steps } (title)}
      <!-- The nearest step. Between two steps the larger one wins: they go from small to large. -->
      {@const uses = Object.groupBy(today, ({ size }) =>
        Object.values(steps).reduce((best, step) =>
          Math.abs(sizeOf(step) - size) <= Math.abs(sizeOf(best) - size) ? step : best
        )
      )}
      <h2>{title}</h2>
      <p>{today.length} values today, {Object.keys(steps).length} in the proposal. {text}</p>
      <table>
        <thead>
          <tr><th>Name</th><th>Value</th><th>Would replace (number of uses)</th></tr>
        </thead>
        <tbody>
          {#each Object.entries(steps) as [name, value] (name)}
            <tr>
              <td><code>{name}</code></td>
              <td><code>{value}</code></td>
              <td>
                {uses[value]?.map(({ text, files }) => `${text} (${files.length})`).join(', ')}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    {/each}
  </DesignPage>
</Story>

<style>
  .note {
    width: fit-content;
    border: 2px dashed var(--accent);
    padding: 0.75rem 1rem;
    font-size: 1.125rem;
    font-weight: 600;
  }
</style>
