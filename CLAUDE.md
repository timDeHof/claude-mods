# claude-mods

Each top-level folder is one Claude Code mod. `.claude-plugin/marketplace.json` lists them as the `tim-tools` marketplace.

## Checks

Run `scripts/check <mod>` before pushing. It validates and tests the mod on the Claude Code version its `.github/workflows/<mod>.yml` pins, which is older than a local `claude` and lacks props and events newer builds have. A local `claude plugin test` alone can pass where CI fails.

## Review

Reviewing a diff, apply every rule in `CODING_STANDARDS.md`.

## Which copy a session runs

`tim-tools` is the `~/Dev/claude-mods` checkout. Each new session loads the enabled mods from its working tree, so a branch or uncommitted edit there is live too. The copies in `~/.claude/plugins/cache/tim-tools/` aren't loaded. After a merge, fast-forward that checkout to `main`, then restart. In `claude plugin list --json`, `readFromFolder` is the folder a mod loads from, and `folderVersion` is its version there.

To see a branch live, `claude plugin disable <mod>@tim-tools`, start with `claude --plugin-dir <mod>`, and `claude plugin enable <mod>@tim-tools` afterwards, so what you see is the branch's copy alone.
