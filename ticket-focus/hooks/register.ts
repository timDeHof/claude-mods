import type { Register } from 'claude-code'

import { band } from './features/band'
import { command } from './features/command'
import { drift } from './features/drift'
import { gate } from './features/gate'
import { pane } from './features/pane'
import { pin } from './features/pin'

export const register: Register = on => {
  command(on)
  pin(on)
  gate(on)
  drift(on)
  band(on)
  pane(on)
}
