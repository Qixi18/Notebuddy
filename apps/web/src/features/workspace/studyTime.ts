import { getExpectedUserId } from '../../api/http'
import { readStorage, writeStorage } from '../../utils/safeStorage'

const dateKey = (date: Date) => [date.getFullYear(), date.getMonth() + 1, date.getDate()].join('-')
function key() {
  const user = getExpectedUserId()
  return user ? 'notebuddy.reading-time.' + encodeURIComponent(user) : undefined
}
function days(id: string): Record<string, number> {
  try {
    const parsed = JSON.parse(readStorage(id) ?? '{}')
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, number] => typeof entry[1] === 'number' && entry[1] > 0,
      ),
    )
  } catch {
    return {}
  }
}
export function studySummary(now = new Date()) {
  const id = key()
  const elapsed = id ? days(id) : {}
  const cursor = new Date(now)
  let streak = 0
  while (elapsed[dateKey(cursor)] >= 60000) {
    streak++
    cursor.setDate(cursor.getDate() - 1)
  }
  return { minutes: Math.floor((elapsed[dateKey(now)] ?? 0) / 60000), streak }
}

// Count only focused reading with recent activity. Never backfill time from visits.
export function trackReading() {
  const id = key()
  if (!id) return
  let last = Date.now()
  let activeUntil = last + 90000
  const tick = () => {
    const now = Date.now()
    const delta = Math.min(now, activeUntil) - last
    last = now
    if (delta <= 0 || delta > 15000 || !document.hasFocus() || document.hidden || key() !== id) return
    const elapsed = days(id)
    const date = dateKey(new Date(now))
    elapsed[date] = (elapsed[date] ?? 0) + delta
    writeStorage(id, JSON.stringify(elapsed))
  }
  const activity = () => {
    if (Date.now() > activeUntil) last = Date.now()
    activeUntil = Date.now() + 90000
  }
  const reset = () => {
    last = Date.now()
    activity()
  }
  const events = ['keydown', 'pointerdown', 'scroll']
  for (const event of events) document.addEventListener(event, activity, true)
  window.addEventListener('focus', reset)
  const timer = window.setInterval(tick, 10000)
  return () => {
    tick()
    window.clearInterval(timer)
    window.removeEventListener('focus', reset)
    for (const event of events) document.removeEventListener(event, activity, true)
  }
}
