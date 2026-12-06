import type { FreeBusy } from '../../../shared/api'
import { canonicalZone, ianaZone, isZone } from '../../../shared/zones'
import { OUTLOOK_BASE, outlookRequest, type OutlookDeps } from './client'
import { parseUtc } from './map'

interface OutlookSchedule {
  ScheduleId: string
  ScheduleItems?: { Status: string; Start: { DateTime: string }; End: { DateTime: string } }[]
  WorkingHours?: { DaysOfWeek?: string[]; StartTime?: string; EndTime?: string; TimeZone?: { Name?: string } }
  Error?: { Message?: string; ResponseCode?: string }
}

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']

// Free/busy of people in the same organization, like the Scheduling Assistant shows it. Times come back in UTC.
export async function getOutlookSchedule(deps: OutlookDeps, emails: string[], start: number, end: number): Promise<FreeBusy[]> {
  const utc = (ms: number): object => ({ DateTime: new Date(ms).toISOString().slice(0, 19), TimeZone: 'UTC' })
  const answer = await outlookRequest<{ value: OutlookSchedule[] }>(deps, OUTLOOK_BASE + 'calendar/getschedule', {
    method: 'POST',
    body: { Schedules: emails, StartTime: utc(start), EndTime: utc(end), AvailabilityViewInterval: 30 }
  })
  return answer.value.map((s) => ({
    email: s.ScheduleId,
    busy: (s.ScheduleItems ?? [])
      .map((item) => ({ start: parseUtc(item.Start.DateTime), end: parseUtc(item.End.DateTime), status: item.Status.toLowerCase() }))
      .filter((item) => item.status !== 'free')
      .sort((a, b) => a.start - b.start),
    workingHours: workingHours(s.WorkingHours),
    error: s.Error ? (s.Error.Message ?? s.Error.ResponseCode ?? 'unknown') : null
  }))
}

// null when a part is missing or the zone is one the app does not know (a custom Outlook zone).
function workingHours(w: OutlookSchedule['WorkingHours']): FreeBusy['workingHours'] {
  const name = w?.TimeZone?.Name ?? ''
  const timeZone = canonicalZone(ianaZone(name) ?? name)
  if (!w?.DaysOfWeek || !w.StartTime || !w.EndTime || !isZone(timeZone)) return null
  return {
    days: w.DaysOfWeek.map((day) => DAYS.indexOf(day.toLowerCase())).filter((day) => day >= 0),
    start: w.StartTime.slice(0, 5),
    end: w.EndTime.slice(0, 5),
    timeZone
  }
}
