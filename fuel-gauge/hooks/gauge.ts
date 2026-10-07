import type { SessionContextUsage, SessionRateLimit } from 'claude-code'

import type { Gauge, Reading } from '../types'

export type GaugeName = 'fiveHour' | 'weekly' | 'context'
export type Level = 'green' | 'gold' | 'red'

export const GAUGES: readonly GaugeName[] = ['fiveHour', 'weekly', 'context']
export const TITLE: Record<GaugeName, string> = {
  fiveHour: '5-hour limit',
  weekly: 'Weekly limit',
  context: 'Context',
}
export const COLOR: Record<Level, string> = {
  green: '#2e9e5b',
  gold: '#d4a017',
  red: '#d64545',
}

const KIND: Record<string, GaugeName> = { five_hour: 'fiveHour', seven_day: 'weekly' }
const DOT: Record<Level, string> = { green: '🟢', gold: '🟡', red: '🔴' }
const BAR_CELLS = 8
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

export const levelOf = (percent: number): Level =>
  percent >= 80 ? 'red' : percent >= 60 ? 'gold' : 'green'

// The warning a figure has reached: 0 (none), 80 or 95.
export const warningOf = (percent: number) => (percent >= 95 ? 95 : percent >= 80 ? 80 : 0)

export const cellsOf = (percent: number, cells: number) => {
  const filled = Math.round((Math.min(100, Math.max(0, percent)) / 100) * cells)

  return percent > 0 ? Math.max(1, filled) : 0
}

export const readingOf = (
  usage: { context: SessionContextUsage; rateLimits: readonly SessionRateLimit[] },
  now: number,
): Reading => {
  const reading: Reading = { fiveHour: null, weekly: null, context: null, now }

  for (const limit of usage.rateLimits) {
    const name = KIND[limit.kind]
    const at = limit.resetsAt === undefined ? Number.NaN : Date.parse(limit.resetsAt)

    if (name !== undefined) {
      reading[name] = { percent: limit.percentUsed, resetsAt: Number.isFinite(at) ? at : null }
    }
  }

  if (usage.context.percent !== undefined) {
    reading.context = { percent: usage.context.percent, resetsAt: null }
  }

  return reading
}

export const formatPercent = (percent: number) => `${Math.floor(percent)}%`

export const formatRefill = (gauge: Gauge, now: number) => {
  if (gauge.resetsAt === null) {
    return undefined
  }

  const left = gauge.resetsAt - now

  if (left <= 0) {
    return 'refill due'
  }

  if (left < MINUTE) {
    return 'refills in under 1m'
  }

  const days = Math.floor(left / DAY)
  const hours = Math.floor((left % DAY) / HOUR)
  const minutes = Math.floor((left % HOUR) / MINUTE)
  const parts = days > 0 ? [`${days}d`, `${hours}h`] : hours > 0 ? [`${hours}h`, `${minutes}m`] : [`${minutes}m`]

  return `refills in ${parts.filter(part => !part.startsWith('0')).join(' ') || parts[0]}`
}

// The status line has no colors of its own: a colored dot carries the level.
export const formatStatus = (reading: Reading) => {
  const parts: string[] = []

  if (reading.fiveHour !== null) {
    const { percent } = reading.fiveHour
    const filled = cellsOf(percent, BAR_CELLS)
    const bar = '▰'.repeat(filled) + '▱'.repeat(BAR_CELLS - filled)
    const refill = formatRefill(reading.fiveHour, reading.now)

    parts.push(
      `5h ${DOT[levelOf(percent)]} ${bar} ${formatPercent(percent)}${refill === undefined ? '' : ` · ${refill}`}`,
    )
  }

  if (reading.weekly !== null) {
    parts.push(`week ${DOT[levelOf(reading.weekly.percent)]} ${formatPercent(reading.weekly.percent)}`)
  }

  if (reading.context !== null) {
    parts.push(`context ${DOT[levelOf(reading.context.percent)]} ${formatPercent(reading.context.percent)}`)
  }

  return parts.length === 0 ? '⛽ no reading yet' : `⛽ ${parts.join(' │ ')}`
}

export const formatWarning = (name: GaugeName, gauge: Gauge, now: number) => {
  const isNearlyOut = warningOf(gauge.percent) === 95
  const at = `⛽ ${TITLE[name]} at ${formatPercent(gauge.percent)}`

  if (name === 'context') {
    return isNearlyOut
      ? `${at}, nearly full. Run /compact or start a fresh chat now.`
      : `${at}. Run /compact or start a fresh chat soon.`
  }

  const refill = formatRefill(gauge, now)
  const tail = refill === undefined ? '' : ` It ${refill}.`

  return isNearlyOut ? `${at}, nearly out.${tail}` : `${at}.${tail}`
}

// A half-circle dial, drawn where the surface has Svg. The marks sit at 60 and 80.
export const dialSvg = (percent: number) => {
  const color = COLOR[levelOf(percent)]
  const point = (share: number, radius: number) => {
    const angle = Math.PI * (1 - share)

    return `${(100 + radius * Math.cos(angle)).toFixed(1)} ${(100 - radius * Math.sin(angle)).toFixed(1)}`
  }
  const share = Math.min(100, Math.max(0, percent)) / 100
  const value = share === 0
    ? ''
    : `<path d="M 20 100 A 80 80 0 0 1 ${point(share, 80)}" fill="none" stroke="${color}" stroke-width="16" stroke-linecap="round"/>`
  const marks = [0.6, 0.8]
    .map(mark => `<path d="M ${point(mark, 92)} L ${point(mark, 98)}" stroke="#888888" stroke-width="2"/>`)
    .join('')

  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 116" width="200" height="116">',
    '<path d="M 20 100 A 80 80 0 0 1 180 100" fill="none" stroke="#888888" stroke-opacity="0.3" stroke-width="16" stroke-linecap="round"/>',
    value,
    marks,
    `<text x="100" y="98" text-anchor="middle" font-family="system-ui, sans-serif" font-size="36" font-weight="700" fill="${color}">${formatPercent(percent)}</text>`,
    '</svg>',
  ].join('')
}
