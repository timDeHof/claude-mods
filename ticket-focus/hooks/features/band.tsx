import { atom, read, update } from 'claude-code'
import type { On } from 'claude-code'

import { EMPTY, PANE, gateLine, label } from '../core/ticket'

// The pending and the accepted ticket and the globs edits are held to. Each
// file that reads it names it here: the validator reads a reference only in
// the file that uses it.
const focus = atom({ plugin: 'ticket-focus', key: 'focus' } as const, EMPTY)

// The band above the prompt: a pending ticket to accept or discard, or the
// accepted one and how edits are gated.
export function band(on: On): void {
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const now = await read($, focus)
    const ticket = now.pending ?? now.accepted

    if (e.props.hasSurvey || ticket === null) return next(e)

    const { Box, Button, Text } = $.ui.resolve(e)
    // The desktop has the pane for the ticket's text and scope.
    const details =
      e.surface === 'desktop' ? (
        <Button key="details" label="Details" onPress={() => $.ui.open(PANE)} />
      ) : null

    if (now.pending !== null) {
      return (
        <Box gap={1}>
          <Text wrap="truncate-end">Ticket pending: {label(ticket)}</Text>
          <Button
            key="accept"
            label="Accept"
            variant="primary"
            onPress={() =>
              update($, focus, held =>
                held.pending === null
                  ? held
                  : { pending: null, accepted: held.pending, scope: [] },
              )
            }
          />
          <Button
            key="discard"
            label="Discard"
            onPress={() => update($, focus, held => ({ ...held, pending: null }))}
          />
          {details}
        </Box>
      )
    }

    return (
      <Box gap={1}>
        <Text dimColor wrap="truncate-end">
          Ticket: {label(ticket)} · {gateLine(now.scope)}
        </Text>
        {details}
      </Box>
    )
  })
}
