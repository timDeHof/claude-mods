import { atom, read, update } from 'claude-code'
import type { On } from 'claude-code'

import { visible } from '../core/text'
import {
  EMPTY,
  acceptDrawn,
  clearDrawn,
  discardDrawn,
  gateLine,
  globsOf,
  label,
  rescopeDrawn,
} from '../core/ticket'

// The pending and the accepted ticket and the globs edits are held to. Each
// file that reads it names it here: the validator reads a reference only in
// the file that uses it.
const focus = atom({ plugin: 'ticket-focus', key: 'focus' } as const, EMPTY)

// The status marks, written out whole: no ticket text reaches the markup.
const MARK = {
  pending:
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="none" stroke="#d97706" stroke-width="2" stroke-dasharray="3 2"/></svg>',
  accepted:
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="#16a34a"/><path d="M4.5 8.2l2.3 2.3 4.7-5" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
} as const

// The ticket in a pane: its state, its text as the model reads it, the scope
// to accept it with or change, and the way to drop it.
export function pane(on: On): void {
  // The id is PANE's, written out: the validator reads a matcher's literals.
  on('ui.render', { component: 'Pane', requestId: 'ticket-focus' }, async ($, e) => {
    const now = await read($, focus)
    const ticket = now.pending ?? now.accepted
    const { Box, Button, Link, Text } = $.ui.resolve(e)

    if (ticket === null) {
      return (
        <Box flexDirection="column" padding={1}>
          <Text dimColor>No ticket. Set one with /ticket.</Text>
        </Box>
      )
    }

    const isPending = now.pending !== null
    // What this drawing's controls act on: see acceptDrawn.
    const drawn = ticket.mark
    const state = isPending ? 'pending' : 'accepted'
    let mark = null
    let scope = <Text dimColor>{gateLine(now.scope)}</Text>

    if (e.surface !== 'terminal') {
      const { Svg } = $.ui.resolve(e)

      mark = <Svg source={MARK[state]} alt={`Ticket ${state}`} />
    }

    if (e.surface !== 'mobile') {
      const { Input } = $.ui.resolve(e)

      scope = (
        <Input
          key="scope"
          label="Edit scope"
          placeholder="globs, separated by spaces (none: edits not gated)"
          value={now.scope.join(' ')}
          submitLabel={isPending ? 'Accept ticket' : 'Change scope'}
          onSubmit={value =>
            update($, focus, (isPending ? acceptDrawn : rescopeDrawn)(drawn, globsOf(value)))
          }
        />
      )
    }

    return (
      <Box flexDirection="column" gap={1} padding={1}>
        <Box gap={1} alignItems="center">
          {mark}
          <Text bold>{label(ticket)}</Text>
          <Text dimColor>
            {isPending ? 'pending, not binding yet' : `accepted, ${gateLine(now.scope)}`}
          </Text>
        </Box>
        {ticket.url !== null && ticket.url.startsWith('https://') && <Link href={ticket.url} />}
        <Text>{visible(ticket.body)}</Text>
        {scope}
        <Box gap={1}>
          {isPending ? (
            <Button
              key="discard"
              label="Discard"
              onPress={() => update($, focus, discardDrawn(drawn))}
            />
          ) : (
            <Button key="clear" label="Clear ticket" onPress={() => update($, focus, clearDrawn(drawn))} />
          )}
        </Box>
      </Box>
    )
  })
}
