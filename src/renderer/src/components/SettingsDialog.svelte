<script lang="ts">
  import { flushSync, onDestroy, onMount } from 'svelte'
  import type { Settings, UpdateCheck } from '../../../shared/api'
  import { EVENT_MINUTES, MAX_ZONE_LABEL, WEEK_STARTS } from '../../../shared/settings'
  import { errorMessage } from '../lib/sign-in.svelte'
  import { focusSave } from '../lib/save-focus'
  import { pcZone } from '../lib/time'
  import { focusWrong } from '../lib/wrong-field'
  import ConfirmDialog from './ConfirmDialog.svelte'
  import ReminderList from './ReminderList.svelte'
  import SelectField from './SelectField.svelte'
  import ZonePicker from './ZonePicker.svelte'

  let {
    initial,
    readyVersion,
    onsave,
    onclose,
    onlateerror
  }: {
    initial: Settings
    readyVersion: string | null
    onsave: (settings: Settings) => Promise<void>
    onclose: () => void
    // Something failed after this dialog was closed.
    onlateerror: (text: string, of?: 'settings') => void
  } = $props()

  const SECTIONS = ['General', 'Event settings', 'Appearance']
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
  const THEMES = [
    { id: 'system', label: 'Default' },
    { id: 'light', label: 'Light' },
    { id: 'dark', label: 'Dark' }
  ] as const
  // For an error after the dialog was closed.
  const NAMES: Record<keyof Settings, string> = {
    hour12: 'Time format',
    secondaryTimeZone: 'Second time zone',
    secondaryTimeZoneLabel: 'Label for second time zone',
    eventMinutes: 'Default duration',
    meetingReminders: 'Default reminders for meetings',
    eventReminders: 'Default reminders for other timed events',
    allDayReminders: 'Default reminders for all-day events',
    theme: 'Theme',
    weekStart: 'Start week on',
    showWeekends: 'Show weekends',
    showDeclined: 'Show declined events'
  }

  // An older save can end while this window is open. Then initial changes, and the fields here do not.
  // svelte-ignore state_referenced_locally
  const opened = $state.snapshot(initial)
  // svelte-ignore state_referenced_locally
  let form = $state($state.snapshot(initial))
  let section = $state(SECTIONS[0])
  let saving = $state(false)
  let saveButton: HTMLButtonElement
  let error = $state('')
  let update = $state<UpdateCheck>()
  let checkButton: HTMLButtonElement | undefined = $state()
  let updateMessage: HTMLParagraphElement
  let checking = $state(false)
  let restarting = $state(false)
  let discard = $state<'close' | 'restart' | null>(null)
  let installError = $state('')
  let dialog: HTMLDialogElement | undefined = $state()
  let closed = false
  const now = Date.now()
  // Like Google's checkbox: off saves no secondary zone, and the picked zone and label stay here.
  // svelte-ignore state_referenced_locally
  let showZones = $state(initial.secondaryTimeZone !== null)
  // svelte-ignore state_referenced_locally
  let secondary = $state(initial.secondaryTimeZone ?? pcZone())
  const next = $derived({ ...form, secondaryTimeZone: showZones ? secondary : null })
  const installVersion = $derived(
    readyVersion ?? (update?.status === 'ready' ? update.updateVersion : null)
  )

  onMount(() => void checkUpdates())
  onDestroy(() => (closed = true))

  async function checkUpdates(): Promise<void> {
    if (checking) return
    checking = true
    try {
      update = await window.api.checkForUpdates()
    } catch {
      update = undefined
    } finally {
      checking = false
    }
  }

  async function restartToUpdate(): Promise<void> {
    restarting = true
    installError = ''
    try {
      await window.api.installUpdate()
    } catch (e) {
      installError = errorMessage(e)
      restarting = false
      if (closed) onlateerror(`Could not restart to update. ${installError}`)
    }
  }

  function switchTab(e: KeyboardEvent, i: number): void {
    if (e.key === 'ArrowDown') i = (i + 1) % SECTIONS.length
    else if (e.key === 'ArrowUp') i = (i + SECTIONS.length - 1) % SECTIONS.length
    else if (e.key === 'Home') i = 0
    else if (e.key === 'End') i = SECTIONS.length - 1
    else return
    e.preventDefault()
    section = SECTIONS[i]
    dialog?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[i].focus()
  }

  async function save(): Promise<void> {
    if (saving) return
    const restore = focusSave(saveButton)
    error = ''
    saving = true
    const changed = changes()
    try {
      const edits = Object.fromEntries(changed.map((key) => [key, next[key]]))
      await onsave($state.snapshot({ ...initial, ...edits }))
      // Closed while it saved: onclose would close Settings that were opened again.
      if (!closed) onclose()
    } catch (e) {
      error = errorMessage(e)
      restore()
      if (closed && changed.length > 0)
        onlateerror(
          `Could not save Settings: ${changed.map((key) => NAMES[key]).join(', ')}. ${error}`,
          'settings'
        )
    } finally {
      saving = false
    }
  }

  const changes = (): (keyof Settings)[] =>
    (Object.keys(NAMES) as (keyof Settings)[]).filter(
      (key) => JSON.stringify(next[key]) !== JSON.stringify(opened[key])
    )
  const hasChanges = (): boolean => changes().length > 0

  function close(): void {
    if (hasChanges()) discard = 'close'
    else onclose()
  }

  $effect(() => {
    dialog?.showModal()
    dialog?.querySelector<HTMLButtonElement>('[role="tab"]')?.focus()
  })

  // Move focus before Check disappears. Restart needs a separate Tab.
  $effect.pre(() => {
    if (installVersion && section === 'General' && document.activeElement === checkButton)
      updateMessage.focus()
  })
</script>

<dialog
  class="pz-panel"
  bind:this={dialog}
  aria-labelledby="settings-title"
  oncancel={(e) => {
    // A cancel that cannot be stopped closes anyway: onclose asks then.
    if (!e.cancelable) return
    e.preventDefault()
    close()
  }}
  onclose={() => {
    // Chromium closes without a stoppable cancel on a second Esc with no click or key in between.
    // Ask the same question, and open the dialog again to keep editing.
    if (hasChanges()) dialog?.showModal()
    close()
  }}
  onkeydown={(e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault()
      // Not with a list open: its marked row is not the value yet.
      if (!dialog?.querySelector('[aria-expanded=true]'))
        dialog?.querySelector('form')?.requestSubmit()
    }
  }}
>
  <form
    oninvalidcapture={(e) => {
      // An older save set it.
      error = ''
      // Only reminder amounts have constraints. Reveal the row before it gets the focus.
      flushSync(() => (section = 'Event settings'))
      void focusWrong(e)
    }}
    onsubmit={(e) => {
      e.preventDefault()
      void save()
    }}
  >
    <div class="sidebar" inert={saving}>
      <h2 id="settings-title">Settings</h2>
      <div role="tablist" aria-label="Settings sections" aria-orientation="vertical">
        {#each SECTIONS as name, i (name)}
          <button
            type="button"
            role="tab"
            id="settings-tab-{i}"
            aria-controls="settings-panel-{i}"
            aria-selected={section === name}
            tabindex={section === name ? 0 : -1}
            onclick={() => (section = name)}
            onkeydown={(e) => switchTab(e, i)}
          >
            <svg aria-hidden="true" viewBox="0 0 24 24">
              {#if name === 'General'}
                <path d="M3 7h5m5 0h8M3 17h9m5 0h4" /><circle cx="10.5" cy="7" r="2.5" /><circle
                  cx="14.5"
                  cy="17"
                  r="2.5"
                />
              {:else if name === 'Event settings'}
                <rect x="3" y="5" width="18" height="16" rx="2" /><path
                  d="M7 3v4M17 3v4M3 10h18m-13 5 3 3 5-5"
                />
              {:else}
                <circle cx="12" cy="12" r="9" /><path
                  fill="currentColor"
                  d="M12 3a9 9 0 0 0 0 18Z"
                />
              {/if}
            </svg>
            {name}
          </button>
        {/each}
      </div>
    </div>

    <div
      role="tabpanel"
      id="settings-panel-0"
      inert={saving}
      aria-labelledby="settings-tab-0"
      hidden={section !== 'General'}
    >
      <h3>General</h3>
      <fieldset aria-label="Time">
        <div class="field">
          <SelectField
            label="Time format"
            showLabel
            bind:value={form.hour12}
            options={[
              { value: null, label: 'Default' },
              { value: true, label: '1:00 PM' },
              { value: false, label: '13:00' }
            ]}
          />
        </div>
        <div class="field">Primary time zone<span>Default</span></div>
        <label class="check"
          ><input type="checkbox" bind:checked={showZones} /> Show a second time zone</label
        >
        {#if showZones}
          <div class="zone">
            <ZonePicker
              label="Second time zone"
              bind:value={secondary}
              at={now}
            />
            <label class="field">
              Label
              <input
                aria-label="Label for second time zone"
                maxlength={MAX_ZONE_LABEL}
                bind:value={form.secondaryTimeZoneLabel}
              />
            </label>
          </div>
        {/if}
      </fieldset>

      <div class="rule">
        <fieldset>
          <legend>Updates</legend>
          <div class="update-row">
            <p
              bind:this={updateMessage}
              tabindex="-1"
              role={section === 'General' ? 'status' : undefined}
            >
              {#if installError}
                {installError}
              {:else if installVersion}
                Busy Peasy {installVersion} is ready.
              {:else if checking}
                Checking for updates…
              {:else if update?.status === 'current'}
                Busy Peasy {update.currentVersion} is up to date.
              {:else if update?.status === 'dev'}
                Development version {update.currentVersion}.
              {:else}
                Could not check for updates.
              {/if}
            </p>
            {#if installVersion}
              <button
                type="button"
                class="filled-btn"
                disabled={saving}
                aria-disabled={restarting}
                onclick={() => {
                  if (restarting) return
                  if (hasChanges()) discard = 'restart'
                  else void restartToUpdate()
                }}
              >
                {restarting ? 'Restarting…' : 'Restart to update'}
              </button>
            {:else if update?.status !== 'dev'}
              <button
                bind:this={checkButton}
                type="button"
                class="pill-btn"
                aria-disabled={checking}
                onclick={checkUpdates}>Check for updates</button
              >
            {/if}
          </div>
        </fieldset>
      </div>
    </div>

    <div
      role="tabpanel"
      id="settings-panel-1"
      inert={saving}
      aria-labelledby="settings-tab-1"
      hidden={section !== 'Event settings'}
    >
      <h3>Event settings</h3>
      <div class="field">
        <SelectField
          label="Default duration"
          showLabel
          bind:value={form.eventMinutes}
          options={EVENT_MINUTES.map((value) => ({ value, label: `${value} minutes` }))}
        />
      </div>
      <div class="rule">
        <h4>Default reminders</h4>
        <p class="note">
          These add to Google and Outlook alerts. An event’s own reminders take priority.
        </p>
        <ReminderList
          bind:reminders={form.meetingReminders}
          label="Meetings"
          settings
          hint="Timed events with guests or a video link"
        />
        <ReminderList bind:reminders={form.eventReminders} label="Other timed events" settings />
        <ReminderList
          bind:reminders={form.allDayReminders}
          label="All-day events"
          settings
          allDay
        />
      </div>
    </div>

    <div
      role="tabpanel"
      id="settings-panel-2"
      inert={saving}
      aria-labelledby="settings-tab-2"
      hidden={section !== 'Appearance'}
    >
      <h3>Appearance</h3>
      <fieldset>
        <legend>Theme</legend>
        <div class="themes">
          {#each THEMES as theme (theme.id)}
            <label>
              <span class="preview" aria-hidden="true">
                {#if theme.id !== 'dark'}<i class="light"></i>{/if}
                {#if theme.id !== 'light'}<i class="dark"></i>{/if}
              </span>
              <span
                ><input type="radio" name="theme" value={theme.id} bind:group={form.theme} />
                {theme.label}</span
              >
            </label>
          {/each}
        </div>
      </fieldset>
      <div class="rule">
        <fieldset>
          <legend>Calendar</legend>
          <div class="field">
            <SelectField
              label="Start week on"
              showLabel
              bind:value={form.weekStart}
              options={[
                { value: null, label: 'Default' },
                ...WEEK_STARTS.map((day) => ({ value: day, label: DAYS[day] }))
              ]}
            />
          </div>
          <label class="check"
            ><input type="checkbox" bind:checked={form.showWeekends} /> Show weekends</label
          >
          <label class="check"
            ><input type="checkbox" bind:checked={form.showDeclined} /> Show declined events</label
          >
        </fieldset>
      </div>
    </div>

    <div class="dialog-actions">
      {#if error}<p class="error" role="alert">{error}</p>{/if}
      <button type="button" class="pill-btn" onclick={close}>Cancel</button>
      <button bind:this={saveButton} type="submit" class="filled-btn" aria-disabled={saving}
        >{saving ? 'Saving…' : 'Save'}</button
      >
    </div>
  </form>
</dialog>

{#if discard}
  <ConfirmDialog
    restart={discard === 'restart'}
    onanswer={(yes) => {
      const action = discard
      discard = null
      if (!yes) return
      if (action === 'restart') void restartToUpdate()
      else onclose()
    }}
  />
{/if}

<style>
  dialog {
    width: min(846px, 100vw - 2rem);
    height: min(650px, 100vh - 2rem);
    padding: 0;
    overflow: hidden;
    color: var(--on-surface);
    accent-color: var(--primary);
  }

  form {
    --inset: 32px;
    display: grid;
    grid-template: minmax(0, 1fr) auto / 208px minmax(0, 1fr);
    height: 100%;
  }

  .sidebar {
    grid-row: 1 / -1;
    overflow: auto;
    padding: 26px 13px;
    border-right: 1px solid var(--line);
    background: color-mix(in oklab, var(--stone-3) 50%, transparent);
  }

  h2 {
    margin: 0 0 24px 14px;
    font-size: 1.375rem;
    font-weight: 400;
  }

  [role='tablist'] {
    display: grid;
    gap: 6px;
  }

  [role='tab'] {
    display: flex;
    align-items: center;
    gap: 11px;
    padding: 11px 12px;
    border: 0;
    border-left: 3px solid transparent;
    border-radius: var(--radius);
    background: transparent;
    text-align: left;
    cursor: pointer;
    font-size: 15px;
    line-height: 1.35;
  }

  [role='tab']:hover {
    background: var(--hover);
  }

  [role='tab'][aria-selected='true'] {
    background: var(--accent-wash);
    border-color: var(--accent);
    font-weight: 600;
  }

  svg {
    width: 19px;
    height: 19px;
    flex: none;
    color: var(--on-surface-variant);
    stroke: currentColor;
    fill: none;
    stroke-width: 1.7;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  [aria-selected='true'] svg {
    color: var(--primary);
  }

  [role='tabpanel'] {
    overflow: auto;
    scrollbar-gutter: stable;
    scrollbar-width: thin;
    scrollbar-color: var(--outline) transparent;
    scroll-padding: 12px;
    padding: 26px var(--inset);
  }

  h3 {
    margin: 0 0 22px;
    font-size: 18px;
    font-weight: 500;
    letter-spacing: 0.055em;
  }

  .rule {
    border-top: 1px solid var(--line);
    margin-top: 20px;
    padding-top: 18px;
  }

  fieldset {
    min-width: 0;
    margin: 0;
    padding: 0;
    border: 0;
  }

  legend,
  h4 {
    margin: 0 0 8px;
    padding: 0;
    font: 600 17px var(--font);
    font-size-adjust: 0.46;
    letter-spacing: normal;
  }

  .note {
    margin: 0;
    font-size: 13px;
    color: var(--on-surface-variant);
    line-height: 1.35;
  }

  .update-row,
  .field,
  .check {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .update-row {
    flex-wrap: wrap;
  }

  .update-row p {
    margin: 0;
    flex: 1 1 190px;
    overflow-wrap: anywhere;
  }

  .field {
    min-height: 40px;
    justify-content: space-between;
    margin-bottom: 8px;
  }

  .field > span,
  .field :global(.select),
  .field input {
    width: 202px;
    padding-inline: 9px;
  }

  .field > span {
    padding-left: 10px;
    color: var(--on-surface-variant);
  }

  .field :global(.select),
  .field input {
    height: 36px;
  }

  .field input {
    border: 1px solid var(--outline);
    border-radius: var(--radius);
    background: var(--surface);
    color: inherit;
    font: inherit;
  }

  .check {
    min-height: 36px;
    cursor: pointer;
  }

  input[type='checkbox'],
  input[type='radio'] {
    width: 15px;
    height: 15px;
    margin: 0;
  }

  .zone {
    margin: 10px 0 0 25px;
  }

  .zone .field {
    margin-bottom: 0;
  }

  .zone :global(.combo) {
    /* For the arrow below. */
    position: relative;
    margin-bottom: 10px;
  }

  .zone :global(.combo::after) {
    content: '';
    position: absolute;
    top: 13px;
    right: 14px;
    width: 7px;
    height: 7px;
    border: solid currentColor;
    border-width: 0 2px 2px 0;
    transform: rotate(45deg);
    pointer-events: none;
  }

  .zone :global(input[role='combobox']) {
    height: 36px;
    padding-right: 32px;
    text-overflow: ellipsis;
  }

  .themes {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 14px;
    margin: 6px 0;
  }

  .themes label,
  .themes span {
    display: flex;
    align-items: center;
    gap: 7px;
    cursor: pointer;
  }

  .themes label {
    flex-direction: column;
    gap: 10px;
  }

  .themes .preview {
    width: 100%;
    height: 92px;
    gap: 0;
    border: 1px solid var(--outline);
    border-radius: var(--radius);
    overflow: hidden;
  }

  label:has(:checked) .preview {
    border-color: var(--primary);
  }

  .light {
    --bar: #e9dcc8;
    --edge: #decfb7;
    --paper: #fcf8f1;
  }

  .dark {
    --bar: #483727;
    --edge: #594533;
    --paper: #251c15;
  }

  /* Default shows half of each calendar. */
  .preview i {
    flex: 1;
    height: 100%;
    opacity: 0.9;
    background:
      linear-gradient(var(--orange, #c66b20) 0 0) 8% 34% / 40% 10% no-repeat,
      linear-gradient(var(--green, #528974) 0 0) 87% 73% / 40% 10% no-repeat,
      linear-gradient(var(--bar) 21%, transparent 21%),
      repeating-linear-gradient(90deg, var(--edge) 0 1px, transparent 1px 25%),
      repeating-linear-gradient(var(--edge) 0 1px, var(--paper) 1px 21%);
  }

  .preview i:not(:only-child) {
    background-size:
      80% 10%,
      80% 10%,
      100%,
      200% 100%,
      100%;
    background-position:
      center 34%,
      center 73%,
      0 0,
      0 0,
      0 0;
  }

  .light:not(:only-child) {
    --green: transparent;
  }
  .dark:not(:only-child) {
    --orange: transparent;
  }

  .dialog-actions {
    align-items: center;
    margin: 0;
    padding: 16px calc(var(--inset) + 10px) 16px var(--inset);
  }

  .error {
    margin: 0 auto 0 0;
    font-size: 13px;
    line-height: 1.35;
    color: var(--error);
    overflow-wrap: anywhere;
    max-height: 72px;
    overflow: auto;
  }

  @media (max-width: 850px) {
    form {
      --inset: 20px;
      grid-template-columns: 168px minmax(0, 1fr);
    }

    .sidebar {
      padding-inline: 8px;
    }
    h2 {
      margin-left: 10px;
    }
    [role='tab'] {
      gap: 7px;
      padding-inline: 7px;
      font-size: 14px;
    }
  }

  @media (max-height: 600px) {
    [role='tabpanel'],
    .sidebar {
      padding-block: 12px;
    }
    h2,
    h3 {
      margin-bottom: 10px;
    }
    .rule {
      margin-top: 8px;
      padding-top: 8px;
    }
    legend,
    h4 {
      margin-bottom: 4px;
    }
    .field {
      min-height: 36px;
      margin-bottom: 2px;
    }
    .check {
      min-height: 30px;
    }
    .themes {
      margin-block: 4px;
    }
    .themes label {
      gap: 6px;
    }
    .themes .preview {
      height: 60px;
    }
    .zone,
    .zone :global(.combo) {
      margin-block: 4px;
    }
    .dialog-actions {
      padding-block: 10px;
    }
  }

  @media (forced-colors: active) {
    [aria-selected='true'] {
      border-color: Highlight;
    }
  }
</style>
