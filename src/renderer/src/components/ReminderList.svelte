<script lang="ts">
  import { tick } from 'svelte'
  import type { EventReminder } from '../../../shared/api'
  import {
    MAX_REMINDERS,
    MAX_REMINDER_MINUTES,
    MIN_ALL_DAY_MINUTES,
    allDayParts
  } from '../../../shared/reminders'
  import { formats } from '../lib/settings.svelte'
  import { REMINDER_UNITS, allDayReminderText, reminderUnit } from '../lib/time'
  import { tip } from '../lib/tip'
  import SelectField from './SelectField.svelte'

  // Edits a list of reminders, like Google Calendar's notifications: [type] [number] [unit] before.
  // All-day events, like Google: [type] [number] [days|weeks] before at [time].
  let {
    reminders = $bindable(),
    label,
    allDay = false,
    settings = false,
    hint
  }: {
    reminders: EventReminder[]
    label: string
    allDay?: boolean
    settings?: boolean
    hint?: string
  } = $props()
  const id = $props.id()
  let list: HTMLDivElement

  const units = $derived(allDay ? REMINDER_UNITS.filter((u) => u.minutes >= 1440) : REMINDER_UNITS)
  const pad = (n: number): string => String(n).padStart(2, '0')

  // Each row keeps its unit, so "2 hours" stays "2 hours" while the user types. time: HH:MM, all-day only.
  // wrong: Save found a wrong amount. Its red text goes once the amount is right.
  function rowOf(r: EventReminder): {
    amount: number
    unit: number
    time: string
    alarm: boolean
    wrong?: boolean
  } {
    if (!allDay)
      return {
        amount: r.minutes / reminderUnit(r.minutes),
        unit: reminderUnit(r.minutes),
        time: '',
        alarm: r.alarm
      }
    const { days, time } = allDayParts(r.minutes)
    const unit = days > 0 && days % 7 === 0 ? 10_080 : 1440
    return {
      amount: (days * 1440) / unit,
      unit,
      time: `${pad(Math.floor(time / 60))}:${pad(time % 60)}`,
      alarm: r.alarm
    }
  }

  function minutesOf(r: ReturnType<typeof rowOf>): number {
    const before = Math.round((r.amount || 0) * r.unit)
    if (!allDay) return Math.min(MAX_REMINDER_MINUTES, Math.max(0, before))
    const [h, m] = r.time.split(':').map(Number)
    return Math.min(MAX_REMINDER_MINUTES, Math.max(MIN_ALL_DAY_MINUTES, before - (h * 60 + m || 0)))
  }

  // Every 15 minutes, plus a time set another way (e.g. 09:38). A list, not a time field: the native field ignores the
  // app's 12/24 h setting.
  const QUARTERS = Array.from(
    { length: 96 },
    (_, i) => `${pad(Math.floor(i / 4))}:${pad((i % 4) * 15)}`
  )
  const timesFor = (time: string): string[] =>
    QUARTERS.includes(time) ? QUARTERS : [...QUARTERS, time].sort()
  function timeLabel(time: string): string {
    const [h, m] = time.split(':').map(Number)
    return formats.time.format(new Date(2000, 0, 1, h, m))
  }

  // svelte-ignore state_referenced_locally
  let rows = $state(reminders.map(rowOf))

  async function add(): Promise<void> {
    rows.push(
      allDay
        ? { amount: 1, unit: 1440, time: '09:00', alarm: false }
        : { amount: 10, unit: 1, time: '', alarm: false }
    )
    await tick()
    const types = list.querySelectorAll<HTMLElement>('.reminder .select:first-child')
    types[rows.length - 1].focus()
  }

  async function remove(i: number): Promise<void> {
    rows.splice(i, 1)
    await tick()
    const buttons = list.querySelectorAll<HTMLButtonElement>('.reminder .icon-btn')
    const next = buttons[i] ?? buttons[i - 1] ?? list.querySelector<HTMLButtonElement>('.add')
    next?.focus()
  }

  // A wrong amount has no minutes, so the list never looks the same as the saved one or the defaults.
  const fits = (r: ReturnType<typeof rowOf>): boolean =>
    Number.isInteger(r.amount) && r.amount >= 0 && r.amount * r.unit <= MAX_REMINDER_MINUTES

  $effect(() => {
    reminders = rows.map((r) => ({ minutes: fits(r) ? minutesOf(r) : NaN, alarm: r.alarm }))
  })
</script>

<div class="reminders" class:settings role="group" aria-label={label} bind:this={list}>
  {#if settings}
    <div class="heading">
      <div>
        <strong>{label}</strong>{#if hint}<span class="note">{hint}</span>{/if}
      </div>
      <button
        type="button"
        class="text-btn add"
        disabled={rows.length >= MAX_REMINDERS}
        onclick={add}
      >
        <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M8 1v14M1 8h14" /></svg>
        Add reminder
      </button>
    </div>
  {/if}
  {#each rows as row, i (row)}
    {@const max = Math.floor(MAX_REMINDER_MINUTES / row.unit)}
    <!-- All-day rows are named by their text, like Google's list. -->
    <div
      class="reminder"
      role={allDay ? 'group' : undefined}
      aria-label={allDay ? allDayReminderText(minutesOf(row), formats.time) : undefined}
    >
      <SelectField
        label="Reminder {i + 1} type"
        bind:value={row.alarm}
        options={[
          { value: false, label: 'Notification' },
          { value: true, label: 'Alarm' }
        ]}
      />
      <input
        type="number"
        aria-label={allDay ? `Reminder ${i + 1} days or weeks before` : `Reminder ${i + 1} time`}
        aria-invalid={row.wrong || undefined}
        aria-describedby={row.wrong ? `${id}-${i}` : undefined}
        min="0"
        {max}
        step="1"
        required
        bind:value={row.amount}
        oninvalid={() => (row.wrong = true)}
        {@attach (field) => {
          // Again after each new amount, and after a new unit: it has another limit.
          void [row.amount, row.unit]
          if (field.validity.valid) row.wrong = false
        }}
      />
      <SelectField
        label="Reminder {i + 1} unit"
        bind:value={row.unit}
        options={units.map(({ minutes, label }) => ({
          value: minutes,
          label: row.amount === 1 ? label.slice(0, -1) : label
        }))}
      />
      {#if allDay}
        <span>before at</span>
        <SelectField
          label="Reminder {i + 1} time of day"
          bind:value={row.time}
          options={timesFor(row.time).map((time) => ({ value: time, label: timeLabel(time) }))}
        />
      {:else}
        <span>before</span>
      {/if}
      <button
        type="button"
        class="icon-btn"
        aria-label="Remove reminder {i + 1}"
        {@attach tip('Remove')}
        onclick={() => remove(i)}
      >
        <svg viewBox="0 0 24 24"
          ><path
            d="M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19l5.6-5.6 5.6 5.6 1.4-1.4-5.6-5.6z"
          /></svg
        >
      </button>
    </div>
    {#if row.wrong}
      <p id="{id}-{i}" class="field-error" role="alert">Enter a whole number from 0 to {max}.</p>
    {/if}
  {/each}
  {#if rows.some((r) => r.alarm)}
    <p class="note">
      Alarms appear on every screen and ring until you join, snooze or dismiss them.
    </p>
  {/if}
  {#if allDay && rows.some((r) => r.amount === 0)}
    <p class="note">Only Busy Peasy sends same-day reminders.</p>
  {/if}
  {#if !settings}
    <button type="button" class="pill-btn add" disabled={rows.length >= MAX_REMINDERS} onclick={add}
      >Add reminder</button
    >
  {/if}
</div>

<style>
  .reminders {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.5rem;
  }

  .reminder {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .reminder :global(.select) {
    height: 2.25rem;
    padding: 0 0.5rem;
    color: inherit;
  }

  input {
    height: 2.25rem;
    padding: 0 0.5rem;
    border: 1px solid var(--outline);
    border-radius: var(--radius);
    background: var(--surface);
    color: inherit;
    font: inherit;
  }

  input {
    width: 4.5rem;
  }

  input[aria-invalid='true'] {
    border-color: var(--error);
    box-shadow: inset 0 -2px 0 var(--error);
  }

  /* Below the number: after the type and the gap. */
  .field-error {
    margin: -0.25rem 0 0 7.5rem;
  }

  /* Keep the next controls aligned when "Notification" changes to "Alarm", or "minutes" to "minute". */
  .reminders:not(.settings) :global(.select:first-child) {
    min-width: 7rem;
  }

  .reminders:not(.settings) input + :global(.select) {
    min-width: 5.5rem;
  }

  .note {
    margin: 0;
    color: var(--on-surface-variant);
    font-size: 0.8125rem;
  }

  .settings {
    margin-top: 14px;
    align-items: stretch;
    gap: 5px;
  }

  :global(.settings) + .settings {
    border-top: 1px solid var(--line);
    padding-top: 10px;
  }

  .heading,
  .text-btn {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .heading {
    justify-content: space-between;
  }
  strong {
    font-size: 15px;
    font-weight: 600;
  }
  .heading .note {
    margin-left: 8px;
  }
  .text-btn {
    padding: 0;
    letter-spacing: 0.07em;
  }
  .text-btn svg {
    width: 14px;
    height: 14px;
    stroke: currentColor;
    stroke-width: 1.7;
  }
  .settings :global(.select:first-child) {
    width: 137px;
  }
  .settings input {
    width: 82px;
  }
  .settings .field-error {
    margin: 0 0 0 145px;
  }
  .settings input + :global(.select) {
    width: 98px;
  }
  .settings .reminder span {
    white-space: nowrap;
    color: var(--on-surface-variant);
  }
  .settings .icon-btn {
    margin-inline: auto -4px;
    flex: none;
    justify-items: end;
  }

  @media (max-width: 850px) {
    .settings .reminder {
      gap: 5px;
    }
    .settings :global(.select) {
      padding-inline: 6px;
    }
    .settings :global(.select:first-child) {
      width: 119px;
    }
    .settings input {
      width: 75px;
      padding-inline: 6px;
    }
    .settings [role='group'] input {
      width: 54px;
    }
    .settings .field-error {
      margin-left: 124px;
    }
    .settings input + :global(.select) {
      width: 86px;
    }
    .settings .icon-btn {
      width: 30px;
    }
  }

  @media (max-height: 600px) {
    .settings p {
      margin-bottom: 6px;
    }
    .settings:not(:has(.reminder)) {
      margin-top: 8px;
    }
    :global(.settings) + .settings:not(:has(.reminder)) {
      padding-top: 6px;
    }
  }
</style>
