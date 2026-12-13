// Calendar-only validation shared by search and booking; no business TimeZone/today policy.
export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false
  const date = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

// The accommodation's local date takes priority when an existing response supplies its zone.
export function calendarToday(timeZone?: string, now = new Date()): string {
  if (timeZone) {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).formatToParts(now)
      return ['year', 'month', 'day']
        .map((type) =>
          parts.find((part) => part.type === type)?.value.padStart(type === 'year' ? 4 : 2, '0'),
        )
        .join('-')
    } catch (error) {
      if (!(error instanceof RangeError)) throw error
    }
  }
  const local = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
  return local.map((value, index) => String(value).padStart(index === 0 ? 4 : 2, '0')).join('-')
}
