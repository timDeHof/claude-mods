import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import type { Ticket } from '../../types'
import { parseArgs } from '../core/args'
import { PENDING_NOTE } from '../core/prompts'
import { EMPTY, PANE, gateLine, issueTicket, label, textTicket } from '../core/ticket'

// The pending and the accepted ticket and the globs edits are held to. Each
// file that reads it names it here: the validator reads a reference only in
// the file that uses it.
const focus = atom({ plugin: 'ticket-focus', key: 'focus' } as const, EMPTY)

const USAGE = [
  '/ticket 42               read GitHub issue 42 as the ticket',
  '/ticket <text>           take the text as the ticket',
  '/ticket accept [globs]   accept the pending ticket, edits held to the globs',
  '/ticket scope [globs]    change the globs (none: edits are not gated)',
  '/ticket clear            drop the ticket',
  '',
  'A glob is relative to the project. With any glob set, an edit outside the',
  'project needs an absolute glob that names its folder, such as /private/tmp/**.',
].join('\n')

// The origins that are the person's own gesture: Enter at the prompt, the
// Remote Control bridge, and the host's own turn under `claude -p`.
const PERSON: ReadonlySet<string> = new Set(['composer', 'bridge', 'sdk'])

async function readIssue($: EngineInterface, number: number): Promise<Ticket | string> {
  try {
    const ran = await $.process.run([
      'gh',
      'issue',
      'view',
      String(number),
      '--json',
      'number,title,body,url,comments',
    ])

    return ran.exitCode === 0
      ? issueTicket(ran.stdout)
      : `gh could not read issue ${number}: ${ran.stderr.trim()}`
  } catch (error) {
    return `gh could not read issue ${number}: ${String(error)}`
  }
}

// Opens the pane where the desktop draws; the terminal keeps to its band. The
// ticket is set whether or not a pane could be opened for it.
async function showPane($: EngineInterface): Promise<void> {
  try {
    const surfaces = await $.session.surfaces()

    if (surfaces.includes('desktop')) await $.ui.open(PANE)
  } catch {
    // Nothing draws a pane here.
  }
}

// `/ticket`: how the person sets, accepts, narrows and clears the ticket.
export function command(on: On): void {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'ticket',
      description: 'Set, accept or clear the ticket the agent is held to',
      argumentHint: '[issue number | text | accept [globs] | scope [globs] | clear]',
    })

    return next(e)
  })

  on('command.run', { command: 'ticket' }, async ($, e) => {
    const action = parseArgs(e.args)
    const now = await read($, focus)

    if (action.kind === 'status') {
      const lines = [
        now.accepted && `Accepted: ${label(now.accepted)} (${gateLine(now.scope)})`,
        now.pending && `Pending: ${label(now.pending)}. Accept it with /ticket accept [globs].`,
      ].filter(Boolean)

      return { text: [...(lines.length === 0 ? ['No ticket.'] : lines), '', USAGE].join('\n') }
    }

    // The model, a peer session or another plugin may read the ticket, never
    // change what the agent is held to.
    if (!PERSON.has(e.origin.kind)) {
      return { text: 'Only the person can set, accept, change or clear the ticket.' }
    }

    if (action.kind === 'clear') {
      await update($, focus, () => EMPTY)

      return { text: 'Ticket cleared.' }
    }

    if (action.kind === 'accept') {
      const ticket = now.pending

      if (ticket === null) return { text: 'No pending ticket. Set one with /ticket first.' }

      await update($, focus, () => ({ pending: null, accepted: ticket, scope: action.globs }))

      return { text: `Accepted ${label(ticket)} (${gateLine(action.globs)}).` }
    }

    if (action.kind === 'scope') {
      if (now.accepted === null) return { text: 'No accepted ticket.' }

      await update($, focus, held => ({ ...held, scope: action.globs }))

      return { text: `Scope changed (${gateLine(action.globs)}).` }
    }

    const ticket =
      action.kind === 'issue' ? await readIssue($, action.number) : textTicket(action.text)

    if (typeof ticket === 'string') return { text: ticket }

    await update($, focus, held => ({ ...held, pending: ticket }))
    await showPane($)

    return {
      text: [
        `Pending ticket: ${label(ticket)}`,
        ...(ticket.url === null ? [] : [ticket.url]),
        '',
        ticket.body,
        '',
        'Not binding yet. Accept it with /ticket accept [globs].',
      ].join('\n'),
      context: [PENDING_NOTE],
    }
  })
}
