// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0
//
// Copied from github.com/anthropics/claude-code-playground (claude-code/mods/blast-radius
// at e9ab132) and changed: asks through $.ui.ask where no pane can open, says why it
// refused, reports every risky command on the line, runs none of the project's code to
// measure, and does not count paths that use shell syntax it can't expand.
//
// Blast Radius: holds a risky Bash command and shows what it would change.
//
// tool.call (Bash): if the command is risky, work out its blast radius, open a
// pane with Proceed and Cancel, and hold the call until one is pressed.
// ui.render (Pane): draws the report. If the surface won't place the pane (a
// narrow terminal), the same report is drawn in the AbovePrompt band instead.
// Where no screen is attached (an SDK host), $.ui.ask puts it as a question.
//
// Holding: a hook has 10 s of its own time, but time spent inside a `$` call is
// free. So the hold loop waits on a short `$.process.run(["sleep", ...])` until
// a button's onPress sets the decision.
//
// The host reads `on(...)` and `$.noun.method(...)` from source, so they are
// spelled literally, and helpers that take `$` are top-level functions.

const PANE_ID = "blast-radius";
const POLL_SECONDS = "0.25";
const HOLD_LIMIT_MS = 10 * 60 * 1000;
const LIST_MAX = 10;

// The call being held, or null. One at a time: Bash calls in a turn run in order.
let held = null;

export function register(on) {
  on("tool.call", { tool: "Bash" }, async ($, e, next) => {
    const risks = classify(String(e.command ?? ""));
    if (risks.length === 0) {
      return next(e);
    }
    // One hold at a time. If another risky call is already held (a subagent's,
    // say), wait until it is answered. `held` is claimed with no await between
    // the check and the claim, so two waiting calls can't both get through.
    while (held !== null) {
      if (next.signal.aborted) {
        return { deny: "Blast Radius held this command and did not run it: the turn was interrupted. Do not retry it unless the user asks you to." };
      }
      await $.process.run(["sleep", POLL_SECONDS], { timeoutMs: 5000 });
    }
    const mine = { command: String(e.command), label: risks.map((r) => r.label).join(", "), report: null, decision: null, where: "pane" };
    held = mine;

    let opened = { isPlaced: false };
    let decision;
    let summary = mine.label;
    let detail = ""; // what went wrong, or what the person typed
    try {
      // Measure where the command will run: the session folder, moved by any
      // `cd dir &&` or `git -C dir` earlier in the same command line.
      const sessionCwd = await $.session.cwd();
      const reports = [];
      for (const risk of risks) {
        const cwd = risk.dir ? await resolveDir($, sessionCwd, risk.dir) : sessionCwd;
        reports.push(cwd === null
          ? { summary: `${risk.label} in ${risk.dir}`, lines: [], note: `Couldn't find the folder ${risk.dir}, so I couldn't measure what this would change.` }
          : await measure($, risk, cwd));
      }
      mine.report = combine(reports);
      summary = mine.report.summary;

      try {
        opened = await $.ui.open({ id: PANE_ID, title: "Blast Radius", focus: true, rows: paneRows(mine) });
        if (!opened.isPlaced) {
          mine.where = "band";
        }
      } catch {
        // No screen to draw on. If asking fails too, the outer catch refuses.
        mine.where = "ask";
        const text = question(mine);
        const answer = text === null ? null : await $.ui.ask(text, { header: "Blast Radius", options: ["Cancel", "Proceed"] });
        mine.decision = text === null ? "long" : { Proceed: "proceed", Cancel: "cancel" }[answer] ?? "other";
        detail = answer;
      }
      $.ui.invalidate("ui.render");

      const startedAt = await $.clock.now();
      while (mine.decision === null) {
        if (next.signal.aborted) {
          mine.decision = "interrupted";
          break;
        }
        if ((await $.clock.now()) - startedAt > HOLD_LIMIT_MS) {
          mine.decision = "timeout";
          break;
        }
        await $.process.run(["sleep", POLL_SECONDS], { timeoutMs: 5000 });
      }
    } catch (error) {
      mine.decision = next.signal.aborted ? "interrupted" : "error"; // anything unexpected refuses the command
      detail = String(error?.message ?? error).slice(0, 300);
    } finally {
      decision = mine.decision;
      // Close this call's pane before releasing the hold, so the next call's
      // pane can't be the one that gets closed.
      try {
        if (opened.isPlaced) {
          await $.ui.close({ id: PANE_ID });
        }
      } catch {
        // the pane is already gone
      }
      if (held === mine) {
        held = null;
      }
      $.ui.invalidate("ui.render");
    }

    if (decision === "proceed") {
      $.ui.toast("Blast Radius: running it");
      return next(e);
    }
    const why = {
      cancel: "the user pressed Cancel",
      timeout: "no answer within 10 minutes",
      interrupted: "the turn was interrupted",
      other: `the user answered "${detail}"`,
      error: `Blast Radius hit an error while holding it (${detail})`,
    }[decision] ?? "no answer was recorded";
    if (decision === "long") {
      return { deny: `Blast Radius held this command and did not run it: it is too long to show the user in full. It would have: ${summary}. Split it into shorter commands, so the user can read each one.` };
    }
    return {
      deny: `Blast Radius held this command and did not run it: ${why}. It would have: ${summary}. Do not retry it unless the user asks you to.`,
    };
  }).catch(($, e, next) =>
    // Without this, Claude Code skips a hook that throws, and the command runs unheld.
    next.called ? next(e) : { deny: "Blast Radius failed while reading this command, so it was not run. Do not retry it unless the user asks you to." },
  );

  on("ui.render", { component: "Pane" }, ($, e, next) => {
    if (e.requestId !== PANE_ID || held === null || held.report === null) {
      return next(e);
    }
    return draw($.ui.resolve(e), held);
  });

  on("ui.render", { component: "AbovePrompt" }, ($, e, next) => {
    if (held === null || held.report === null || held.where !== "band") {
      return next(e);
    }
    return draw($.ui.resolve(e), held);
  });
}

/** One report for the whole line, so Proceed never covers a risky command it found but didn't name. */
function combine(reports) {
  if (reports.length === 1) {
    return reports[0];
  }
  const lines = reports.flatMap((r) => r.lines);
  return {
    summary: `run ${reports.length} risky commands: ${reports.map((r, i) => `(${i + 1}) ${r.summary}`).join("; ")}`,
    lines: lines.slice(0, LIST_MAX),
    more: Math.max(0, lines.length - LIST_MAX) + reports.reduce((n, r) => n + (r.more ?? 0), 0),
    note: ["Each was measured before any of them runs.", ...new Set(reports.map((r) => r.note).filter(Boolean))].join(" "),
  };
}

// $.ui.ask refuses a question over about 2,000 characters.
const QUESTION_MAX = 1900;

/**
 * The report as one question, for a session with no screen to draw it on. Only the file list is ever
 * left out to make it fit; null when the command and its risks don't fit without it.
 */
function question({ command, report }) {
  const more = report.more ? [`+ ${report.more} more`] : [];
  const unlisted = `${report.lines.length + (report.more ?? 0)} paths not listed`;
  const ask = (list) => [command, `This would ${report.summary}.`, ...list, report.note, "Run it?"].filter(Boolean).join("\n");
  return [ask([...report.lines, ...more]), ask([unlisted])].find((text) => text.length <= QUESTION_MAX) ?? null;
}

// ---- What counts as risky -------------------------------------------------

// sudo options that take a value, so the value isn't read as the command.
const SUDO_VALUE_OPTIONS = new Set(["-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-T", "-U"]);
// Commands that only read, so a bare word "migrate" in them isn't a migration.
const READ_ONLY = new Set(["ls", "cat", "echo", "printf", "grep", "rg", "find", "less", "head", "tail", "cd", "git"]);

/** A folder a later `cd arg` moves to, given the folder so far (null = the session folder). */
function joinDir(dir, arg) {
  if (arg === undefined || arg === "~" || arg.startsWith("/") || arg.startsWith("~/")) {
    return arg ?? "~";
  }
  return dir ? `${dir}/${arg}` : arg;
}

// What separates two commands. An & in a redirect (2>&1, &>) doesn't.
const SEPARATOR = /&&|\|\||;|\||\n|(?<![<>])&(?!>)/;
const SEPARATOR_HERE = new RegExp(SEPARATOR.source, "y");
const HEREDOC_HERE = /<<(-?)[ \t]*((?:'[^'\n]*'|"[^"\n]*"|\\[^\n]|[^\s;&|<>()'"\\])+)/y;
const BACKTICKS_HERE = /`((?:[^`\\]|\\[^])*)`/y;
const SINGLE_QUOTED_HERE = /'[^']*'/y;
const ANSI_QUOTED_HERE = /'(?:[^'\\]|\\[^])*'/y; // the '...' of $'...', where \' doesn't close it

/** What a sticky regex matches at one place in the text, or undefined. */
function matchAt(regex, text, at) {
  regex.lastIndex = at;
  return regex.exec(text) ?? undefined;
}

/**
 * The commands in `command`, split where the shell would split them: not inside quotes. The commands
 * in a $( ... ) or backticks are split out too. `asides` are here-document lines and comments.
 * `isClosed` is false when a quote, a $( or a backtick has no end, so the split can't be trusted.
 * `isText` reads a here-document's body: only what the shell would run in it is split out.
 */
function split(command, isText = false) {
  const segments = [];
  const asides = [];
  const outer = []; // the levels around the $( ... ) being read; each has quotes of its own
  // `math` is how many parens deep a (( ... )) starts, or 0. In one, << is a shift.
  let level = { text: "", isQuoted: isText, parens: 0, math: 0, from: 0 };
  let heredocs = []; // here-documents that start at the next line
  let bareDollar = -1; // the place after a $ that would make a quote there $'...'
  let i = 0;
  while (i < command.length) {
    const char = command[i];
    const pair = command.slice(i, i + 2);
    let taken = char;
    if (char === "\\") {
      taken = pair;
      level.text += pair === "\\\n" ? "" : pair; // a backslash at a line's end joins the lines
      if (pair === "\\\n" && bareDollar === i) {
        bareDollar += 2;
      }
    } else if (pair === "$(") {
      taken = pair;
      outer.push(level);
      level = { text: "", isQuoted: false, parens: 0, math: command[i + 2] === "(" ? 1 : 0, from: segments.length };
    } else if (char === "`") {
      const ticks = matchAt(BACKTICKS_HERE, command, i);
      const inner = ticks && split(ticks[1].replace(level.isQuoted ? /\\([`\\$"])/g : /\\([`\\$])/g, "$1"));
      if (!inner?.isClosed) {
        return { segments, asides, isClosed: false };
      }
      taken = ticks[0];
      inner.segments[0] = `(${inner.segments[0]}`;
      inner.segments[inner.segments.length - 1] += " )";
      segments.push(...inner.segments);
      asides.push(...inner.asides);
      level.text += "$()";
    } else if (char === '"' && !(isText && outer.length === 0)) {
      level.isQuoted = !level.isQuoted;
      level.text += char;
    } else if (level.isQuoted) {
      level.text += char;
    } else if (char === "'") {
      const quoted = matchAt(bareDollar === i ? ANSI_QUOTED_HERE : SINGLE_QUOTED_HERE, command, i);
      // bash and zsh disagree on where $$'...' ends.
      if (quoted === undefined || command.slice(i - 2, i) === "$$") {
        return { segments, asides, isClosed: false };
      }
      taken = quoted[0];
      level.text += taken;
    } else if (char === "#" && /(?:^|\s)$/.test(level.text)) {
      taken = command.slice(i).match(/^[^\n]*/)[0];
      asides.push(taken.slice(1));
    } else if (pair === "<<") {
      const isHereString = command[i + 2] === "<";
      const heredoc = isHereString || level.math > 0 ? undefined : matchAt(HEREDOC_HERE, command, i);
      if (heredoc !== undefined) {
        const end = heredoc[2].replace(/'([^']*)'|"([^"]*)"|\\(.)/g, (_, single, double, plain) => single ?? double ?? plain);
        heredocs.push({ isIndented: heredoc[1] !== "", end, isLiteral: end !== heredoc[2] });
      }
      taken = heredoc?.[0] ?? (isHereString ? "<<<" : pair);
      level.text += taken;
    } else if (char === ")" && level.parens === 0 && outer.length > 0) {
      segments.push(level.text);
      // Read as a ( subshell ), so a cd inside it doesn't outlive it.
      segments[level.from] = `(${segments[level.from]}`;
      segments[segments.length - 1] += " )";
      level = outer.pop();
      level.text += "$()";
    } else {
      const separator = matchAt(SEPARATOR_HERE, command, i)?.[0];
      if (separator !== undefined) {
        segments.push(level.text);
        level.text = "";
        taken = separator;
      } else {
        level.parens = Math.max(0, level.parens + (char === "(" ? 1 : char === ")" ? -1 : 0));
        if (level.math > level.parens) {
          level.math = 0;
        } else if (level.math === 0 && pair === "((") {
          level.math = level.parens;
        }
        if (char === "$") {
          bareDollar = i + 1;
        }
        level.text += char;
      }
    }
    i += taken.length;
    if (taken === "\n" && !level.isQuoted) {
      for (const { isIndented, end, isLiteral } of heredocs) {
        const from = asides.length;
        let line;
        while (i < command.length && line !== end) {
          const raw = command.slice(i).match(/^[^\n]*/)[0];
          i += raw.length + 1;
          line = isIndented ? raw.replace(/^\t+/, "") : raw;
          if (line !== end) {
            asides.push(raw);
          }
        }
        if (!isLiteral) {
          const inner = split(asides.slice(from).join("\n"), true);
          if (!inner.isClosed) {
            return { segments, asides, isClosed: false };
          }
          segments.push(...inner.segments);
          asides.push(...inner.asides);
        }
      }
      heredocs = [];
    }
  }
  if (!isText) {
    segments.push(level.text);
  }
  return { segments, asides, isClosed: level.isQuoted === isText && outer.length === 0 };
}

// Commands that never run what is in their quotes, such as a commit message.
const KEEPS_TEXT = /^[\s({]*(?:gh|grep|rg|git(?:\s+-C\s+\S+)?\s+(?:commit|tag|log|grep))\s/;
// Commands that do run it.
const RUNS_TEXT = /\b(?:sh|bash|zsh|dash|ksh|eval|ssh|su|xargs)\b/;

/** Risks named in text that may or may not run, so they are held but not measured. */
function classifyText(text) {
  const parts = text.split(SEPARATOR);
  if (RUNS_TEXT.test(text)) {
    parts.push(...text.split(/["']/).slice(1).flatMap((part) => part.split(SEPARATOR)));
  }
  const risks = parts.map((part) => classifySegment(part, null, [])).filter((risk) => risk !== null && risk.cd === undefined);
  const labels = risks.map((risk) => [risk.label, ...(risk.targets ?? [])].join(" "));
  return [...new Set(labels)].map((label) => ({ kind: "unread", label, dir: null }));
}

/** Every risky segment of a shell command, in order. */
function classify(command) {
  const { segments, asides, isClosed } = split(command);
  if (!isClosed) {
    const named = classifyText(command);
    return named.length > 0 ? named : [{ kind: "unread", label: "a command with a quote or backtick I can't match", dir: null }];
  }
  let dir = null; // where a `cd` earlier on the line moved to; null means the session folder
  const scopes = []; // dir to restore when a ( subshell ) closes
  const pushed = []; // pushd stack, for popd
  const risks = [];
  for (const raw of segments) {
    const opens = (raw.match(/^\s*\(+/)?.[0].trim().length) ?? 0;
    // Trailing redirects and & don't hide a closing ) : `(cd sub && make) > log`.
    const tail = raw.replace(/(?:\s*(?:\d*>>?|&>>?|<)\s*\S+|\s*&)+\s*$/, "");
    const closes = (tail.match(/\)+\s*$/)?.[0].trim().length) ?? 0;
    for (let k = 0; k < opens; k += 1) {
      scopes.push(dir);
    }
    const risk = classifySegment(raw, dir, pushed);
    if (risk?.cd !== undefined) {
      dir = risk.cd; // a cd, pushd or popd moved the folder
    } else if (risk !== null) {
      risks.push(risk);
    } else if (/["']/.test(raw) && !KEEPS_TEXT.test(raw)) {
      risks.push(...classifyText(raw));
    }
    for (let k = 0; k < closes && scopes.length > 0; k += 1) {
      dir = scopes.pop(); // a cd inside ( ... ) doesn't outlive it
    }
  }
  return [...risks, ...asides.flatMap(classifyText)];
}

// Words that can come before the real command without changing what it does.
const PREFIXES = new Set(["command", "exec", "env", "nohup", "time", "then", "do", "else", "!"]);

/** One segment: a risk, { cd } for a folder change, or null. */
function classifySegment(segment, dir, pushed) {
  {
    const words = tokenize(segment.trim().replace(/^[({]+\s*/, "").replace(/\s*[)}]+$/, ""));
    while (words.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0])) {
      words.shift(); // leading VAR=value
    }
    if (words[0] === "sudo") {
      words.shift();
      while (words.length > 0 && words[0].startsWith("-")) {
        const option = words.shift();
        if (SUDO_VALUE_OPTIONS.has(option)) {
          words.shift();
        }
      }
    }
    while (words.length > 0 && (PREFIXES.has(words[0]) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]))) {
      words.shift();
    }
    if (words[0] === "nice") {
      words.shift();
      if (words[0] === "-n") {
        words.splice(0, 2);
      } else if (/^-\d+$/.test(words[0] ?? "")) {
        words.shift();
      }
    }
    const [first, ...args] = words;
    if (first === undefined) {
      return null;
    }
    const cmd = first.replace(/^\\/, ""); // \rm skips aliases; it's still rm
    if (cmd === "cd") {
      return { cd: args[0] === "-" ? "-" : joinDir(dir, args[0]) };
    }
    if (cmd === "pushd") {
      pushed.push(dir);
      return { cd: joinDir(dir, args[0]) };
    }
    if (cmd === "popd") {
      return { cd: pushed.length > 0 ? pushed.pop() : "-" };
    }
    if (cmd === "rm" || cmd.endsWith("/rm")) {
      const flags = args.filter((a) => a.startsWith("-"));
      const recursive = flags.some((f) => f === "--recursive" || (/^-[^-]/.test(f) && /[rR]/.test(f)));
      const force = flags.some((f) => f === "--force" || (/^-[^-]/.test(f) && f.includes("f")));
      if (recursive || force) {
        const targets = args.filter((a) => !a.startsWith("-") || a === "-");
        return { kind: "rm", label: `rm ${flags.join(" ")}`.trim(), targets, dir };
      }
    }
    if (cmd === "git") {
      // Git's own options come before the subcommand; -C moves where it runs.
      let gitDir = dir;
      let i = 0;
      while (i < args.length && args[i].startsWith("-")) {
        if (args[i] === "-C" && i + 1 < args.length) {
          gitDir = joinDir(gitDir, args[i + 1]);
          i += 2;
        } else if (args[i] === "-c" && i + 1 < args.length) {
          i += 2;
        } else {
          i += 1;
        }
      }
      const sub = args[i];
      const rest = args.slice(i + 1);
      const options = args.slice(0, i);
      if (sub === "reset" && rest.includes("--hard")) {
        return { kind: "git-reset", label: "git reset --hard", args: rest, options, dir: gitDir };
      }
      if (sub === "clean") {
        return { kind: "git-clean", label: "git clean", args: rest, dir: gitDir };
      }
      if (sub === "push" && rest.some((a) => a === "--force" || a === "-f" || a.startsWith("--force-with-lease") || /^\+/.test(a))) {
        return { kind: "git-push-force", label: "git push --force", args: rest, dir: gitDir };
      }
      const stagedOnly = sub === "restore" && rest.includes("--staged") && !rest.includes("--worktree") && !rest.includes("-W");
      if ((sub === "checkout" || sub === "restore") && rest.includes(".") && !stagedOnly) {
        return { kind: "git-checkout", label: `git ${sub} -- .`, args: rest, options, dir: gitDir };
      }
    }
    const joined = words.join(" ");
    if (/\balembic\s+upgrade\b/.test(joined)) {
      return { kind: "migrate", label: "alembic upgrade", dir };
    }
    if (/\bdb:migrate(?!:status\b)/.test(joined)) {
      return { kind: "migrate", label: "db:migrate", dir };
    }
    if (/\bprisma\s+migrate\b/.test(joined)) {
      return { kind: "migrate", label: "prisma migrate", dir };
    }
    if (/\bmanage\.py\s+migrate\b/.test(joined)) {
      return { kind: "migrate", label: "manage.py migrate", dir };
    }
    if (!READ_ONLY.has(cmd) && args.includes("migrate")) {
      return { kind: "migrate", label: "migrate", dir };
    }
  }
  return null;
}

// Resolves a `cd` target to an absolute folder, or null if it doesn't exist.
// The target is passed as an argument, never as source.
const CD_SCRIPT = `unset CDPATH; d="$1"; case "$d" in "~") d="$HOME";; "~/"*) d="$HOME/\${d#\\~/}";; esac; cd -- "$d" 2>/dev/null && pwd -P`;

async function resolveDir($, sessionCwd, dir) {
  if (dir === "-") {
    return null; // `cd -` depends on the shell's history
  }
  const run = await $.process.run(["bash", "-c", CD_SCRIPT, "blast-radius", dir], { cwd: sessionCwd, timeoutMs: 5000 });
  const out = run.stdout.trim();
  return run.exitCode === 0 && out !== "" ? out : null;
}

/** Splits one segment into words as the shell does: quoted and bare parts that touch are one word. */
function tokenize(text) {
  const words = text.match(/(?:"(?:[^"\\]|\\.)*"|'[^']*'|\\.|\S)+/g) ?? [];
  // A quote left without its pair stays in the word, so measureRm won't count that path.
  return words.map((word) => word.replace(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g, (_, double, single) => double ?? single));
}

// ---- Measuring the blast radius -------------------------------------------

/** { summary, lines, note } for the pane. Never throws: a failed read is said, not hidden. */
async function measure($, risk, cwd) {
  try {
    if (risk.kind === "rm") {
      return await measureRm($, risk, cwd);
    }
    if (risk.kind === "unread") {
      return { summary: `run ${risk.label} (could not measure it)`, lines: [], note: "It is in quotes, a here-document or a comment, so it may be only text." };
    }
    if (risk.kind === "migrate") {
      return { summary: `run ${risk.label} (pending migrations not listed)`, lines: [], note: "Listing them would run the project's own code before you answer." };
    }
    return await measureGit($, risk, cwd);
  } catch (error) {
    return { summary: `${risk.label} (could not measure it)`, lines: [], note: `Could not measure: ${String(error?.message ?? error).slice(0, 200)}` };
  }
}

// The paths are passed to bash as arguments, never as source, so nothing in
// them runs. compgen -G expands a glob without command substitution.
const RM_SCRIPT = `
shopt -s nullglob dotglob
paths=()
for p in "$@"; do
  case "$p" in "~"|"~/"*) p="$HOME\${p#\\~}";; esac
  if [[ "$p" == *[*?[]* ]]; then
    while IFS= read -r m; do paths+=("$m"); done < <(compgen -G "$p")
  elif [[ -e "$p" || -L "$p" ]]; then
    paths+=("$p")
  fi
done
if (( \${#paths[@]} == 0 )); then echo "0 0 0"; exit 0; fi
# A relative path gets ./ in front, so find never reads a name like -delete as an action.
for i in "\${!paths[@]}"; do case "\${paths[$i]}" in /*) ;; *) paths[$i]="./\${paths[$i]}";; esac; done
files=$(find "\${paths[@]}" \\( -type f -o -type l \\) 2>/dev/null | wc -l | tr -d ' ')
kb=$(du -skc "\${paths[@]}" 2>/dev/null | tail -n1 | cut -f1)
echo "$files $(( \${kb:-0} * 1024 )) \${#paths[@]}"
find "\${paths[@]}" \\( -type f -o -type l \\) 2>/dev/null | head -n ${LIST_MAX}
`;

async function measureRm($, risk, cwd) {
  if (risk.targets.length === 0) {
    return { summary: "rm with no paths", lines: [], note: "No paths to expand." };
  }
  // None of this syntax is expanded here, so a count would be wrong.
  if (risk.targets.some((t) => /[$`{(\\"']|^~[^/]/.test(t))) {
    return { summary: `${risk.label} ${risk.targets.join(" ")} (could not measure it)`, lines: [], note: "A path uses shell syntax I don't expand, so I can't tell what this would delete." };
  }
  const run = await $.process.run(["bash", "-c", RM_SCRIPT, "blast-radius", ...risk.targets], { cwd, timeoutMs: 15000 });
  const [head, ...rest] = run.stdout.split("\n").filter((l) => l !== "");
  const [files, bytes, found] = (head ?? "0 0 0").split(" ").map(Number);
  if (!found) {
    return { summary: `delete nothing: no file matches ${risk.targets.join(" ")}`, lines: [], note: "The paths don't exist, so rm has nothing to remove." };
  }
  if (!files) {
    return { summary: `delete ${found} ${found === 1 ? "path" : "paths"} with no files in ${found === 1 ? "it" : "them"}`, lines: [], note: `Paths: ${risk.targets.join(" ")}` };
  }
  return {
    summary: `delete ${files} ${files === 1 ? "file" : "files"} (about ${size(bytes)})`,
    lines: rest.map((l) => l.replace(/^\.\//, "")),
    more: Math.max(0, files - rest.length),
    note: `Paths: ${risk.targets.join(" ")}`,
  };
}

// A repo's own hooks and config can name programs for git to run. These turn off the ones a
// measuring command would start. Filters can't be turned off this way: measureGit looks for them.
const GIT = ["git", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "log.showSignature=false"];

async function measureGit($, risk, cwd) {
  if (risk.kind === "git-push-force") {
    return await measurePush($, risk, cwd);
  }
  if (risk.kind === "git-clean") {
    const flags = [];
    const paths = [];
    let forces = 0;
    for (let i = 0; i < risk.args.length; i += 1) {
      const a = risk.args[i];
      if (a === "--") {
        paths.push(...risk.args.slice(i + 1));
        break;
      }
      if (a === "--force") {
        forces += 1;
      } else if (a === "-e" || a === "--exclude") {
        flags.push(a, risk.args[i + 1] ?? "");
        i += 1;
      } else if (a.startsWith("--exclude=") || /^-e./.test(a)) {
        flags.push(a);
      } else if (/^-[a-zA-Z]+$/.test(a)) {
        forces += a.split("f").length - 1;
        const kept = a.replace(/[finq]/g, ""); // -n is added below; -f, -i and -q would change the dry run
        if (kept !== "-") {
          flags.push(kept);
        }
      } else if (!a.startsWith("-")) {
        paths.push(a);
      }
    }
    if (forces > 1) {
      flags.push("-ff"); // a second -f also removes nested repositories; with -n it only lists them
    }
    const run = await $.process.run([...GIT, "clean", "-n", ...flags, "--", ...paths], { cwd, timeoutMs: 15000 });
    if (run.exitCode !== 0) {
      return { summary: "git clean (could not dry-run it)", lines: [], note: run.stderr.trim().slice(0, 200) };
    }
    const gone = run.stdout.split("\n").filter((l) => l.startsWith("Would remove ")).map((l) => l.slice(13));
    return {
      summary: gone.length === 0 ? "remove nothing: no untracked files match" : `remove ${gone.length} untracked ${gone.length === 1 ? "path" : "paths"}`,
      lines: gone.slice(0, LIST_MAX),
      more: Math.max(0, gone.length - LIST_MAX),
      note: "From git clean -n. Untracked files are not in git, so they can't be recovered.",
    };
  }
  // status and diff run a file's filter. One from the person's own config, such as Git LFS, is theirs.
  const config = await $.process.run([...GIT, "config", "--show-scope", "--includes", "--get-regexp", "^(filter\\..*\\.(clean|process)|submodule\\.recurse)$"], { cwd, timeoutMs: 10000 });
  const hasNone = config.exitCode === 1;
  if (!hasNone && (config.exitCode !== 0 || /^(?:local|worktree)\tfilter\./m.test(config.stdout))) {
    return { summary: `run ${risk.label} (could not measure it)`, lines: [], note: "This repository sets a git filter of its own, or its config can't be read. Measuring could run that filter before you answer." };
  }
  // A submodule has a config of its own, so looking inside one could run what it names.
  const status = await $.process.run([...GIT, "status", "--porcelain", "--ignore-submodules=all"], { cwd, timeoutMs: 15000 });
  if (status.exitCode !== 0) {
    return { summary: `${risk.label} (not a git repo here?)`, lines: [], note: status.stderr.trim().slice(0, 200) };
  }
  const rows = status.stdout.split("\n").filter((l) => l.length > 3 && !l.startsWith("??"));
  // reset --hard drops staged and unstaged changes; checkout -- . drops unstaged ones.
  const lost = risk.kind === "git-reset" ? rows : rows.filter((l) => l[1] !== " ");
  const stat = await $.process.run([...GIT, "diff", "--shortstat", "--no-ext-diff", "--no-textconv", "--ignore-submodules=all", risk.kind === "git-reset" ? "HEAD" : "--"], { cwd, timeoutMs: 15000 });
  const here = lost.length === 0 ? "" : `discard uncommitted changes in ${lost.length} ${lost.length === 1 ? "file" : "files"}`;
  const inSubmodules = recurses(risk, config.stdout) ? "discard any uncommitted changes in submodules (could not measure those)" : "";
  return {
    summary: [here, inSubmodules].filter(Boolean).join(" and ") || "discard nothing: no uncommitted changes",
    lines: lost.slice(0, LIST_MAX).map((l) => `${l.slice(0, 2)} ${l.slice(3)}`),
    more: Math.max(0, lost.length - LIST_MAX),
    note: stat.stdout.trim() !== "" ? `${stat.stdout.trim()}. Uncommitted changes can't be recovered.` : "From git status --porcelain.",
  };
}

/** Whether git would also reset the files in submodules. A flag beats `git -c`, which beats the config. */
function recurses({ args, options }, config) {
  const end = args.indexOf("--");
  const flag = args.slice(0, end === -1 ? args.length : end).filter((a) => /^--(?:no-)?recurse/.test(a)).pop();
  if (flag !== undefined) {
    return !flag.startsWith("--no-");
  }
  const settings = [...`${config}\n${options.join("\n")}`.matchAll(/submodule\.recurse(?:[ =](.*))?$/gim)];
  return settings.length > 0 && !/^(?:false|no|off|0|)$/i.test(settings.pop()[1] ?? "true");
}

async function measurePush($, risk, cwd) {
  const positional = risk.args.filter((a) => !a.startsWith("-"));
  const remote = positional[0] ?? "origin";
  // A refspec is src:dst. With no colon, the local branch of the same name is pushed.
  const spec = (positional[1] ?? "").replace(/^\+/, "");
  let [source, branch] = spec.includes(":") ? spec.split(":") : [spec, spec];
  branch = (branch ?? "").replace(/^refs\/heads\//, "");
  if (!branch) {
    const head = await $.process.run([...GIT, "rev-parse", "--abbrev-ref", "HEAD"], { cwd, timeoutMs: 10000 });
    branch = head.stdout.trim();
    source = "HEAD";
  } else if (branch === "HEAD") {
    // `git push origin HEAD` pushes the current branch to its namesake.
    const head = await $.process.run([...GIT, "rev-parse", "--abbrev-ref", "HEAD"], { cwd, timeoutMs: 10000 });
    branch = head.stdout.trim();
    source = "HEAD";
  }
  source = source || "HEAD";
  const ref = `${remote}/${branch}`;
  const known = await $.process.run([...GIT, "rev-parse", "--verify", "--quiet", ref], { cwd, timeoutMs: 10000 });
  if (known.exitCode !== 0) {
    return { summary: `force-push to ${ref}`, lines: [], note: `No local copy of ${ref}, so I can't tell which commits the push would drop. Run git fetch first.` };
  }
  const log = await $.process.run([...GIT, "log", "--oneline", "--no-decorate", `${source}..${ref}`], { cwd, timeoutMs: 15000 });
  const dropped = log.stdout.split("\n").filter((l) => l !== "");
  return {
    summary: dropped.length === 0 ? `force-push to ${ref}: drops no commits` : `force-push to ${ref}: drops ${dropped.length} ${dropped.length === 1 ? "commit" : "commits"}`,
    lines: dropped.slice(0, LIST_MAX),
    more: Math.max(0, dropped.length - LIST_MAX),
    note: `Commits on ${ref} that ${source} doesn't have, as of the last fetch.`,
  };
}

function size(bytes) {
  if (!Number.isFinite(bytes) || bytes < 1024) {
    return `${bytes || 0} B`;
  }
  const units = ["KB", "MB", "GB", "TB"];
  let n = bytes;
  let i = -1;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i += 1;
  }
  return `${n.toFixed(n < 10 ? 1 : 0)} ${units[i]}`;
}

// ---- Drawing --------------------------------------------------------------

function paneRows({ command, report }) {
  const wrapped = [command, report.summary, report.note ?? ""].reduce((n, text) => n + Math.floor(text.length / 60), 0);
  return Math.min(24, 9 + report.lines.length + (report.more ? 1 : 0) + wrapped);
}

function draw(t, state) {
  const { Box, Text, Button } = t;
  const { report } = state;
  const list = report.lines.map((line, i) => Text({ key: `l${i}`, children: `  ${line}`, wrap: "truncate-end" }));
  if (report.more) {
    list.push(Text({ key: "more", dimColor: true, children: `  + ${report.more} more` }));
  }
  // The buttons answer the call this pane was drawn for, never whichever one is held now.
  const decide = (choice) => () => {
    if (state.decision === null) {
      state.decision = choice;
    }
  };
  return Box({
    flexDirection: "column",
    borderStyle: "round",
    borderColor: "yellow",
    paddingX: 1,
    children: [
      Text({ key: "title", bold: true, color: "yellow", children: `⚠ Blast Radius · ${state.label}` }),
      Text({ key: "sum", children: [Text({ dimColor: true, children: "Would    " }), Text({ color: "red", bold: true, children: report.summary })] }),
      Box({ key: "list", flexDirection: "column", marginTop: 1, children: list }),
      report.note ? Text({ key: "note", dimColor: true, italic: true, children: report.note, wrap: "wrap" }) : null,
      Box({
        key: "buttons",
        marginTop: 1,
        gap: 2,
        children: [
          Button({ key: "proceed", label: "Proceed", hotkey: "1", plain: true, onPress: decide("proceed") }),
          Button({ key: "cancel", label: "Cancel", hotkey: "2", plain: true, autoFocus: true, onPress: decide("cancel") }),
          Text({ key: "hint", dimColor: true, children: "Claude is waiting on your answer" }),
        ],
      }),
      // Last, and never cut: a long one runs on below the buttons, where the pane scrolls.
      Box({ key: "cmd", marginTop: 1, children: Text({ children: [Text({ dimColor: true, children: "Command  " }), Text({ bold: true, children: state.command })], wrap: "wrap" }) }),
    ],
  });
}
