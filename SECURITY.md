# Security

## Reporting a vulnerability

Report it privately through GitHub. Open the repository's **Security** tab and choose **Report a vulnerability**, or go to https://github.com/timDeHof/claude-mods/security/advisories/new. Do not open a public issue for it.

Include the mod's name, your Claude Code version, and the steps that show the problem. One person maintains this repository, so replies are best effort.

## Supported versions

Only the latest commit on `main` is supported. Earlier tagged releases get no fixes.

## What the mods keep on your machine

No mod calls the network itself. Four mods run other programs:

- `blast-radius` runs `bash`, `find`, `du` and `git` to measure what a held command would change, before you answer. It does not run the hooks, `fsmonitor` program or filters that a repository sets for itself. A filter from your own git config, such as Git LFS, can run.
- `verification-ledger` runs `git` to read the working tree, and runs your project's own package scripts (`npm`, `pnpm`, `yarn` or `bun`, as `run <script>`) in a directory you approved.
- `ticket-focus` runs your own `gh` to read an issue.
- `tim-says-done` runs `afplay` to play a sound.

`self-critique` and `ticket-focus` ask the model through Claude Code.

What a mod keeps is plain text, and nothing redacts it. A secret that appears in a command, a file or a script's output can end up in what is kept.

| Mod | What it keeps |
| --- | --- |
| `touch-log` | Each recorded command and file diff, and the text of each changed file as it was before the first change (files up to 1 MB). The commands and diffs are saved so they come back after a restart, for the 20 sessions saved most recently. `/touches export <path>` appends the records to the file you name. |
| `save-point` | A full copy of each file before the agent first changes it, in `.claude/save-points` in the project. A `.gitignore` in that folder keeps the copies out of Git. It also keeps a list of the save points: each file's path and hash, and the start of the message that began the point. |
| `verification-ledger` | The last 20 lines of each check's output. |
| `ascii-canvas` | Your drawings. `/draw save` and `/draw export` write to the file you name. |
| `decision-log`, `receipt`, `play-by-play`, `self-critique`, `ticket-focus` | Session state: the decisions, tallies, steps, reviews and ticket text they show. |
| `fuel-gauge`, `tim-says-done` | Settings and usage readings. |
| `blast-radius` | Nothing. |

Claude Code, not this repository, decides where session state and stored values live on disk.

Check an export, a save point or a shared session for secrets before you pass it on.
