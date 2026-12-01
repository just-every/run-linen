export function willowDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const at = new Date(value + 'T00:00:00Z')
  return Number.isFinite(+at) && at.toISOString().slice(0, 10) === value
}

export function willowTimezone(value: unknown): boolean {
  if (typeof value !== 'string' || !/^(?:UTC|[A-Za-z_]+(?:\/[A-Za-z0-9_+\-]+)+)$/.test(value)) return false
  try { new Intl.DateTimeFormat('en', { timeZone: value }); return true } catch { return false }
}

export function willowRosterUrl(value: unknown): boolean {
  if (typeof value !== 'string' || value.length > 2000) return false
  try {
    const url = new URL(value)
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    return (url.protocol === 'https:' || (loopback && url.protocol === 'http:')) &&
      !url.username && !url.password && !url.hash && url.pathname !== '/'
  } catch { return false }
}

export function willowPointer(value: unknown): boolean {
  return typeof value === 'string' && value.length <= 200 &&
    (value === '' || (value.startsWith('/') && !/~(?![01])|[\x00-\x1f\x7f]/.test(value)))
}
