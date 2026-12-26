# claude-mods

Twelve mods for [Claude Code](https://code.claude.com/docs). Each top-level folder is one mod. Each installs as a plugin from the `tim-tools` marketplace in this repository.

## Mods

| Mod | What it does |
|---|---|
| [`ascii-canvas`](ascii-canvas) | Draw ASCII art on a canvas |
| [`blast-radius`](blast-radius) | Holds risky shell commands and shows what they would change, with Proceed and Cancel |
| [`decision-log`](decision-log) | Records each judgment call the agent makes with the files it names for it, lists its edits to those files under it, and opens them with `/decisions` to accept or overturn, hardest to reverse first |
| [`fuel-gauge`](fuel-gauge) | Shows your 5-hour limit, weekly limit and context in the status line, warns at 80% and 95%, and opens three dials with `/fuel` |
| [`play-by-play`](play-by-play) | A one-line bar above the prompt that says in plain English what the agent is doing right now, with a panel of every step |
| [`receipt`](receipt) | Opens a shop-style receipt for this session with `/receipt`: prompts, files, lines, commands, time, tokens and the API price, with a button to copy it |
| [`save-point`](save-point) | Copies each file before the agent first changes it, and puts the copies back on Undo |
| [`self-critique`](self-critique) | Reviews each reply when its turn ends: a summary, its flaws and its strengths |
| [`ticket-focus`](ticket-focus) | Keeps the agent on the ticket the person accepted |
| [`tim-says-done`](tim-says-done) | Plays a sound and shows a pop-up when a long task ends, when your OK is needed, and when a task fails |
| [`touch-log`](touch-log) | Writes up each change the agent makes as What, Why, Before and After, with the diff or command beside it, for `/touches` to review and append to a work log |
| [`verification-ledger`](verification-ledger) | Tracks verification evidence against Git working-tree snapshots |

## Install

In a Claude Code session, add the marketplace, then install the mods you want:

```text
/plugin marketplace add timDeHof/claude-mods
/plugin install touch-log@tim-tools
```

Replace `touch-log` with any name from the table. See [Install and manage plugins](https://code.claude.com/docs/en/plugins/install) for install scopes and updates.

## Requirements

- CI checks eleven of the twelve mods on Claude Code 2.1.291 to 2.1.294. Each mod's version is `CLAUDE_CODE_VERSION` in `.github/workflows/<mod>.yml`. `ascii-canvas` has no workflow.
- `tim-says-done` plays its sounds with `afplay`, so the sounds need macOS.

## Development

- `scripts/check <mod>` validates and tests one mod on the Claude Code version its workflow pins.
- [`CODING_STANDARDS.md`](CODING_STANDARDS.md) holds the rules a reviewer applies to a diff.
- [`CLAUDE.md`](CLAUDE.md) holds the notes an agent reads when working in this repository.

## Credits

[`blast-radius`](blast-radius) is a changed copy of the mod in [claude-code-playground](https://github.com/anthropics/claude-code-playground), under [Apache 2.0](blast-radius/LICENSE).

The three sounds in [`tim-says-done/sounds`](tim-says-done/sounds) were exported from [Foley](https://usefoley.dev), which is MIT licensed.

## License

MIT, except `blast-radius`. See [LICENSE](LICENSE).
