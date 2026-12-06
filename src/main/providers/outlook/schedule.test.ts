import { describe, expect, it } from 'vitest'
import type { OutlookDeps } from './client'
import { getOutlookSchedule } from './schedule'

function deps(body: unknown): OutlookDeps & { calls: { url: string; init: RequestInit }[] } {
  const calls: { url: string; init: RequestInit }[] = []
  return {
    calls,
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({ url, init })
      return new Response(JSON.stringify(body))
    }) as typeof fetch,
    getToken: () => ({ raw: 'tok', anchor: 'PUID:1', exp: Infinity, upn: 'me@x.com', tid: 't' }),
    sleep: async () => {}
  }
}

const at = (time: string): { DateTime: string; TimeZone: string } => ({ DateTime: `2026-12-08T${time}:00.0000000`, TimeZone: 'UTC' })

describe('getOutlookSchedule', () => {
  it('asks for the people and the range in UTC', async () => {
    const d = deps({ value: [] })
    await getOutlookSchedule(d, ['a@x.com', 'b@x.com'], Date.UTC(2026, 11, 8, 8), Date.UTC(2026, 11, 9, 8))
    expect(d.calls[0].url).toBe('https://outlook.office.com/api/beta/me/calendar/getschedule')
    expect(d.calls[0].init.method).toBe('POST')
    expect(JSON.parse(d.calls[0].init.body as string)).toEqual({
      Schedules: ['a@x.com', 'b@x.com'],
      StartTime: { DateTime: '2026-12-08T08:00:00', TimeZone: 'UTC' },
      EndTime: { DateTime: '2026-12-09T08:00:00', TimeZone: 'UTC' },
      AvailabilityViewInterval: 30
    })
  })

  it('keeps busy times and reads working hours in an IANA zone', async () => {
    const d = deps({
      value: [
        {
          ScheduleId: 'a@x.com',
          ScheduleItems: [
            { Status: 'Tentative', Start: at('14:00'), End: at('15:00') },
            { Status: 'Free', Start: at('11:00'), End: at('12:00') },
            { Status: 'Busy', Start: at('09:00'), End: at('09:30') }
          ],
          WorkingHours: {
            DaysOfWeek: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
            StartTime: '09:00:00.0000000',
            EndTime: '18:00:00.0000000',
            TimeZone: { Name: 'India Standard Time' }
          }
        },
        { ScheduleId: 'out@other.com', Error: { Message: 'Not found', ResponseCode: 'ErrorMailRecipientNotFound' } }
      ]
    })
    expect(await getOutlookSchedule(d, ['a@x.com', 'out@other.com'], 0, 1)).toEqual([
      {
        email: 'a@x.com',
        busy: [
          { start: Date.UTC(2026, 11, 8, 9), end: Date.UTC(2026, 11, 8, 9, 30), status: 'busy' },
          { start: Date.UTC(2026, 11, 8, 14), end: Date.UTC(2026, 11, 8, 15), status: 'tentative' }
        ],
        workingHours: { days: [1, 2, 3, 4, 5], start: '09:00', end: '18:00', timeZone: 'Asia/Calcutta' },
        error: null
      },
      { email: 'out@other.com', busy: [], workingHours: null, error: 'Not found' }
    ])
  })

  it('gives no working hours for a zone the app does not know', async () => {
    const d = deps({
      value: [
        {
          ScheduleId: 'a@x.com',
          ScheduleItems: [],
          WorkingHours: { DaysOfWeek: ['Monday'], StartTime: '09:00:00', EndTime: '17:00:00', TimeZone: { Name: 'Customized Time Zone' } }
        }
      ]
    })
    expect((await getOutlookSchedule(d, ['a@x.com'], 0, 1))[0].workingHours).toBeNull()
  })
})
