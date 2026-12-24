import type { StoryContext } from '@storybook/svelte-vite'

// For play: clicks one control after the story shows, to reach a state that needs a click.
export const click =
  (name: string | RegExp, role = 'button') =>
  async ({ canvas, userEvent }: Pick<StoryContext, 'canvas' | 'userEvent'>): Promise<void> =>
    userEvent.click(await canvas.findByRole(role, { name }))
