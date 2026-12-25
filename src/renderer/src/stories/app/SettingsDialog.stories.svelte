<script module lang="ts">
  import { defineMeta } from '@storybook/svelte-vite'
  import { fn } from 'storybook/test'
  import { fakeApi } from '../../../.storybook/fake-api'
  import { DEFAULT_SETTINGS } from '../../../../shared/settings'
  import SettingsDialog from '../../components/SettingsDialog.svelte'
  import { click } from '../click'

  /** The settings of the app, in three tabs. */
  const { Story } = defineMeta({
    title: 'Components/SettingsDialog',
    component: SettingsDialog,
    args: {
      initial: DEFAULT_SETTINGS,
      readyVersion: null,
      onsave: fn(async () => {}),
      onclose: fn(),
      onlateerror: fn()
    },
    parameters: { docs: { story: { height: '600px' } } }
  })
</script>

<Story name="General" />
<Story name="Event settings" play={click('Event settings', 'tab')} />
<Story name="Appearance" play={click('Appearance', 'tab')} />
<Story
  name="Second time zone"
  args={{
    initial: {
      ...DEFAULT_SETTINGS,
      secondaryTimeZone: 'Asia/Tokyo',
      secondaryTimeZoneLabel: 'Tokyo'
    }
  }}
/>
<Story name="Update is ready" args={{ readyVersion: '1.1.0' }} />
<Story
  name="Restarting"
  args={{ readyVersion: '1.1.0' }}
  beforeEach={() => {
    window.api = fakeApi({ installUpdate: () => new Promise(() => {}) })
  }}
  play={click('Restart to update')}
/>
<Story
  name="Update fails"
  args={{ readyVersion: '1.1.0' }}
  beforeEach={() => {
    window.api = fakeApi({
      installUpdate: async () => {
        throw new Error('Could not install the update.')
      }
    })
  }}
  play={click('Restart to update')}
/>
<Story
  name="Checking for updates"
  beforeEach={() => {
    window.api = fakeApi({ checkForUpdates: () => new Promise(() => {}) })
  }}
/>
<Story
  name="Update check fails"
  beforeEach={() => {
    window.api = fakeApi({
      checkForUpdates: async () => ({ status: 'error', currentVersion: '1.0.0' })
    })
  }}
/>
<Story
  name="Wrong reminder"
  play={async ({ canvas, userEvent }) => {
    await click('Event settings', 'tab')({ canvas, userEvent })
    await userEvent.clear(canvas.getByLabelText('Reminder 1 time'))
    await click('Save')({ canvas, userEvent })
  }}
/>
<Story
  name="Save fails"
  args={{
    onsave: async () => {
      throw new Error('Could not write the settings.')
    }
  }}
  play={click('Save')}
/>
<Story name="Saving" args={{ onsave: () => new Promise(() => {}) }} play={click('Save')} />
<Story
  name="Close with unsaved changes"
  play={async ({ canvas, userEvent }) => {
    await click('Show a second time zone', 'checkbox')({ canvas, userEvent })
    await click('Cancel')({ canvas, userEvent })
  }}
/>
