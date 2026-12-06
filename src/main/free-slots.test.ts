import { describe, expect, it } from 'vitest'
import type { FreeBusy } from '../shared/api'
import { findFreeSlots } from './free-slots'

const H = 3600_000
// Tuesday 2026-12-08, 00:00 UTC. London is UTC in December, Berlin UTC+1, India UTC+5:30.
const DAY = Date.UTC(2026, 11, 8)
const WEEK = [1, 2, 3, 4, 5]

const person = (o: Partial<FreeBusy>): FreeBusy => ({ email: 'a@x.com', busy: [], workingHours: null, error: null, ...o })
const starts = (slots: { start: number }[]): number[] => slots.map((s) => (s.start - DAY) / H)

describe('findFreeSlots', () => {
  it('keeps every person inside their own working hours', () => {
    const london = person({ workingHours: { days: WEEK, start: '09:00', end: '17:00', timeZone: 'Europe/London' } })
    // 09:00-18:00 in India is 03:30-12:30 UTC.
    const india = person({ workingHours: { days: WEEK, start: '09:00', end: '18:00', timeZone: 'Asia/Calcutta' } })
    expect(starts(findFreeSlots([london, india], { start: DAY, end: DAY + 24 * H }, 30, 'UTC'))).toEqual([
      9, 9.5, 10, 10.5, 11, 11.5, 12
    ])
  })

  it('skips busy times and needs the whole length free', () => {
    const p = person({
      workingHours: { days: WEEK, start: '09:00', end: '12:00', timeZone: 'Europe/London' },
      busy: [{ start: DAY + 10 * H, end: DAY + 10.5 * H, status: 'busy' }]
    })
    expect(starts(findFreeSlots([p], { start: DAY, end: DAY + 24 * H }, 60, 'UTC'))).toEqual([9, 10.5, 11])
  })

  it('gives people without working hours Monday to Friday 09:00 to 17:00 in the zone, and leaves out errors', () => {
    const unknown = person({})
    const failed = person({ email: 'b@other.com', error: 'Not found', busy: [{ start: 0, end: DAY * 2, status: 'busy' }] })
    expect(starts(findFreeSlots([unknown, failed], { start: DAY, end: DAY + 24 * H }, 30, 'Europe/Berlin'))).toEqual([
      8, 8.5, 9, 9.5, 10, 10.5, 11, 11.5, 12, 12.5, 13, 13.5, 14, 14.5, 15, 15.5
    ])
    // Saturday.
    expect(findFreeSlots([unknown], { start: DAY + 4 * 24 * H, end: DAY + 5 * 24 * H }, 30, 'Europe/Berlin')).toEqual([])
  })
})
