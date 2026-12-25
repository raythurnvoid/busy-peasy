<script module lang="ts">
  import { defineMeta } from '@storybook/svelte-vite'
  import DesignPage from './DesignPage.svelte'
  import { rules } from './css-values'

  const { Story } = defineMeta({ title: 'Design/Buttons', tags: ['!autodocs'] })

  const buttons = [
    { name: 'filled-btn', label: 'Save', text: 'The main action. One in each view.' },
    { name: 'pill-btn', label: 'Today', text: 'Other actions.' },
    { name: 'text-btn', label: 'Details', text: 'Small extra actions.' },
    { name: 'icon-btn', label: 'Next', text: 'An icon with no text. It needs an aria-label.' }
  ]
  // The mouse is also over a pressed button.
  const states = ['', 'hover', 'hover active', 'focus-visible']

  const ownDisabled = rules.filter(
    ({ file, selector }) =>
      file.endsWith('.svelte') &&
      /^[^:]+(:disabled|\[aria-disabled.*\])$/.test(selector) &&
      selector !== 'input:disabled'
  )

  // A page cannot turn on :hover by itself. So this copies our real rules with :hover to
  // [data-state~='hover'], and the same for the other states.
  function copyStates(): () => void {
    const copy = new CSSStyleSheet()
    const state = /:(hover|active|focus-visible)/g
    for (const sheet of document.styleSheets) {
      for (const rule of sheet.cssRules) {
        if (rule instanceof CSSStyleRule && rule.selectorText.match(state)) {
          copy.insertRule(rule.cssText.replace(state, "[data-state~='$1']"), copy.cssRules.length)
        }
      }
    }
    document.adoptedStyleSheets.push(copy)
    return () => {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => sheet !== copy)
    }
  }
</script>

{#snippet content(name: string, label: string)}
  {#if name === 'icon-btn'}
    <svg viewBox="0 0 24 24"><path d="M8.6 16.6 10 18l6-6-6-6-1.4 1.4 4.6 4.6z" /></svg>
  {:else}
    {label}
  {/if}
{/snippet}

<Story name="Buttons">
  <DesignPage
    title="Buttons"
    intro="Four classes in app.css. A component uses the class on a normal button."
  >
    <table {@attach copyStates}>
      <thead>
        <tr>
          <th>Class</th><th>Normal</th><th>Mouse over</th><th>Pressed</th><th>Keyboard focus</th>
          <th>disabled</th><th>aria-disabled</th>
        </tr>
      </thead>
      <tbody>
        {#each buttons as { name, label, text } (name)}
          <tr>
            <td><code>.{name}</code><br />{text}</td>
            {#each states as state (state)}
              <td>
                <button class={name} data-state={state} aria-label={label}>
                  {@render content(name, label)}
                </button>
              </td>
            {/each}
            <td>
              <button class={name} disabled aria-label={label}>
                {@render content(name, label)}
              </button>
            </td>
            <td>
              <button class={name} aria-disabled="true" aria-label={label}>
                {@render content(name, label)}
              </button>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>

    <p>
      All four look pale when they are disabled, and <code>.filled-btn</code> and
      <code>.text-btn</code> also with aria-disabled (app.css). These components add their own style:
    </p>
    <ul>
      {#each ownDisabled as { file, selector } (file + selector)}
        <li>{file}: <code>{selector}</code></li>
      {/each}
    </ul>

    <h2>Buttons with their own CSS</h2>
    <p>
      Many buttons get their CSS inside one component, so they are not on this page. Some of them:
      the red button (ConfirmDialog), the view buttons (App), the tabs (SettingsDialog), the days
      (MiniMonth) and the links (Sidebar). Open the page of the component to see them.
    </p>
  </DesignPage>
</Story>

<style>
  td:first-child {
    width: 13rem;
  }
</style>
