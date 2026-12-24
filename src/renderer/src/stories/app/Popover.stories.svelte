<script module lang="ts">
  import type { ComponentProps } from 'svelte'
  import { defineMeta } from '@storybook/svelte-vite'
  import { fn } from 'storybook/test'
  import Popover from '../../components/Popover.svelte'
  import { anchor, LONG_TEXT } from '../data'

  /**
   * A card next to what was clicked. A click outside or Esc closes it. EventPopover, QuickCreate
   * and ColorMenu are inside one.
   */
  const { Story } = defineMeta({
    title: 'Components/Popover',
    component: Popover,
    args: { anchor, label: 'Example', onclose: fn() }
  })
</script>

<!-- The dashed box is what was clicked. The popover has no space inside: its content sets it. -->
{#snippet template(args: Omit<ComponentProps<typeof Popover>, 'children'>)}
  {@const { left, top, right, bottom } = args.anchor}
  <div
    style="position: fixed; border: 1px dashed var(--outline)"
    style:left="{left}px"
    style:top="{top}px"
    style:width="{right - left}px"
    style:height="{bottom - top}px"
  ></div>
  <Popover {...args}>
    <div style="padding: 1rem">
      <p>{LONG_TEXT}</p>
      <button class="pill-btn">Button</button>
    </div>
  </Popover>
{/snippet}

<Story name="Right of the box" {template} />
<Story name="Narrow" args={{ width: '15rem' }} {template} />
<Story
  name="Left of the box"
  args={{ anchor: new DOMRect(window.innerWidth - 160, 40, 120, 24) }}
  {template}
/>
<Story
  name="No room left or right"
  args={{ anchor: new DOMRect(40, 40, window.innerWidth - 80, 24) }}
  {template}
/>
<Story
  name="Bottom of the window"
  args={{ anchor: new DOMRect(40, window.innerHeight - 40, 120, 24) }}
  {template}
/>
