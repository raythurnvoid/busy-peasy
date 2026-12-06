import type { FreeBusy, Range } from '../shared/api'
import { weekday } from '../shared/repeat'
import { wallTime } from '../shared/zones'

const STEP = 30 * 60_000
const MAX_SLOTS = 100

// Start times, on the hour or half hour, when everyone is free for the whole length and inside their working hours.
// Someone without working hours gets Monday to Friday, 09:00 to 17:00 in zone. People with an error are left out.
export function findFreeSlots(people: FreeBusy[], range: Range, minutes: number, zone: string): Range[] {
  const known = people.filter((p) => p.error === null)
  const slots: Range[] = []
  for (let start = Math.ceil(range.start / STEP) * STEP; start + minutes * 60_000 <= range.end; start += STEP) {
    const end = start + minutes * 60_000
    const fits = (p: FreeBusy): boolean => {
      const hours = p.workingHours ?? { days: [1, 2, 3, 4, 5], start: '09:00', end: '17:00', timeZone: zone }
      const from = wallTime(start, hours.timeZone)
      const to = wallTime(end, hours.timeZone)
      return (
        hours.days.includes(weekday(from.date)) &&
        from.date === to.date &&
        from.time >= hours.start &&
        to.time <= hours.end &&
        !p.busy.some((b) => b.start < end && b.end > start)
      )
    }
    if (known.every(fits)) slots.push({ start, end })
    if (slots.length === MAX_SLOTS) break
  }
  return slots
}
