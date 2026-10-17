# Coding standards

Rules a reviewer applies to a diff in this repo. Each is a judgement call no check can make. Mechanical rules belong in a test or in `scripts/check`.

## A line that rewords a tool call keeps what ran in reach

When a mod shows the person its own words for a tool call (a summary, a description, the agent's `description` argument), the person can still see exactly what ran: the command, the tool's name, or the change. Keep it on the line itself or in the detail beside it.

- Words the agent supplied are a claim about the call. Show the call next to them so the claim can be checked.
- A summary covers the whole call. One that names only part of it (the first of several chained commands, one file of many) reads as the whole and hides the rest. Where the whole cannot be summarised, show the call as it is.

In play-by-play (`hooks/describe.ts`):

- A Bash step reads as the agent's description, and `detailFor` returns the command, which the panel draws beside it.
- A command that chains, pipes, redirects or substitutes is never matched to the common-commands table. It reads `Running <command>`.
- An MCP step's detail is the tool's own name. An Edit step's detail is the change, `"$29" → "$39"`.
