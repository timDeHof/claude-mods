import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionContextUsage, SessionRateLimit } from 'claude-code'

import type { Reading, Warned } from '../types'
import {
  COLOR,
  GAUGES,
  TITLE,
  cellsOf,
  dialSvg,
  formatPercent,
  formatRefill,
  formatStatus,
  formatWarning,
  levelOf,
  readingOf,
  warningOf,
} from './gauge'

const PANE = 'fuel'
const PANE_TITLE = 'Fuel Gauge'
const HIDDEN_KEY = 'isHidden'
const TICK_MS = 60_000
const WARNING_MS = 15_000
const MAX_BAR_CELLS = 40

const reading = atom({ plugin: 'fuel-gauge', key: 'reading' } as const, {
  fiveHour: null,
  weekly: null,
  context: null,
  now: 0,
})
const warned = atom({ plugin: 'fuel-gauge', key: 'warned' } as const, {
  fiveHour: 0,
  weekly: 0,
  context: 0,
})

type Usage = { context: SessionContextUsage; rateLimits: readonly SessionRateLimit[] }

const readHidden = async ($: EngineInterface) => (await $.store.get(HIDDEN_KEY)) === true

const paint = async ($: EngineInterface, shown: Reading) => {
  $.ui.status((await readHidden($)) ? undefined : formatStatus(shown))
}

// One pop-up per gauge each time it climbs to 80 and to 95. A gauge that
// falls back (a refill, a /compact, a fresh chat) warns again on its way up.
const warn = async ($: EngineInterface, shown: Reading) => {
  const before = await read($, warned)
  const after: Warned = { ...before }

  for (const name of GAUGES) {
    const gauge = shown[name]
    const reached = gauge === null ? 0 : warningOf(gauge.percent)

    if (gauge !== null && reached > before[name]) {
      $.ui.toast(formatWarning(name, gauge, shown.now), { timeoutMs: WARNING_MS })
    }

    after[name] = reached
  }

  await update($, warned, () => after)
}

const measure = async ($: EngineInterface, usage: Usage) => {
  const shown = readingOf(usage, await $.clock.now())

  await update($, reading, () => shown)
  await warn($, shown)
  await paint($, shown)
}

// The refill times count down between measurements.
const tick = async ($: EngineInterface) => {
  const now = await $.clock.now()

  await paint($, await update($, reading, last => ({ ...last, now })))
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'fuel',
      description: 'Open the Fuel Gauge dials, or hide or show its status line',
      argumentHint: '[hide|show]',
    })
    await measure($, await $.session.usage())
    $.clock.every(TICK_MS, () => {
      void tick($).catch(error => $.ui.log(`could not refresh: ${String(error)}`, { to: 'debug' }))
    })

    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    await measure($, e)

    return next(e)
  })

  on('command.run', { command: 'fuel' }, async ($, e) => {
    const typed = e.args.trim()

    if (typed === 'hide' || typed === 'show') {
      await $.store.set(HIDDEN_KEY, typed === 'hide')
      await paint($, await read($, reading))

      return {
        text: typed === 'hide'
          ? 'The Fuel Gauge status line is hidden. The warnings still show. Run /fuel show to bring it back.'
          : 'The Fuel Gauge status line is back.',
      }
    }

    if (typed !== '') {
      return { text: `"${typed}" is not a Fuel Gauge command. Use /fuel, /fuel hide or /fuel show.` }
    }

    const opened = await $.ui.open({ id: PANE, title: PANE_TITLE })

    return {
      text: opened.isPlaced ? 'Fuel Gauge opened.' : `Fuel Gauge could not be shown: ${opened.reason}`,
    }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const shown = await read($, reading)
    const cells = Math.max(10, Math.min(MAX_BAR_CELLS, e.props.bodyColumns - 2))

    if (e.surface === 'terminal') {
      const { Box, Text } = $.ui.resolve(e)

      return (
        <Box flexDirection="column" paddingX={1} gap={1}>
          {GAUGES.map(name => {
            const gauge = shown[name]

            if (gauge === null) {
              return (
                <Box flexDirection="column">
                  <Text bold>{TITLE[name]}</Text>
                  <Text dimColor>No reading yet</Text>
                </Box>
              )
            }

            const color = COLOR[levelOf(gauge.percent)]
            const filled = cellsOf(gauge.percent, cells)
            const refill = formatRefill(gauge, shown.now)
            const bar = (
              <Text>
                <Text color={color}>{'█'.repeat(filled)}</Text>
                <Text dimColor>{'░'.repeat(cells - filled)}</Text>
              </Text>
            )

            return (
              <Box flexDirection="column">
                <Text>
                  <Text bold>{TITLE[name]}</Text>{' '}
                  <Text bold color={color}>
                    {formatPercent(gauge.percent)}
                  </Text>
                </Text>
                {bar}
                {bar}
                {refill !== undefined && <Text dimColor>{refill}</Text>}
              </Box>
            )
          })}
        </Box>
      )
    }

    const { Box, Svg, Text } = $.ui.resolve(e)

    return (
      <Box flexDirection="column" paddingX={1} gap={1}>
        {GAUGES.map(name => {
          const gauge = shown[name]
          const refill = gauge === null ? 'No reading yet' : formatRefill(gauge, shown.now)

          return (
            <Box flexDirection="column" alignItems="center">
              <Text bold>{TITLE[name]}</Text>
              {gauge !== null && (
                <Svg
                  source={dialSvg(gauge.percent)}
                  alt={`${TITLE[name]}: ${formatPercent(gauge.percent)} used`}
                  width={200}
                  height={116}
                />
              )}
              {refill !== undefined && <Text dimColor>{refill}</Text>}
            </Box>
          )
        })}
      </Box>
    )
  })
}
