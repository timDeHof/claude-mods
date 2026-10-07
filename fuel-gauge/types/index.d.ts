export type Gauge = {
  // How much is used, 0 to 100.
  percent: number
  // When it refills, in `$.clock.now()`'s milliseconds. Null: the context,
  // which never refills, or a limit that came without a reset time.
  resetsAt: number | null
}

export type Reading = {
  // Each null until the engine has a figure for it.
  fiveHour: Gauge | null
  weekly: Gauge | null
  context: Gauge | null
  // When the refill times were last counted down from.
  now: number
}

// The highest warning already shown per gauge: 0, 80 or 95.
export type Warned = { fiveHour: number; weekly: number; context: number }

declare module 'claude-code' {
  interface PluginState {
    'fuel-gauge': { reading: Reading; warned: Warned }
  }
}
