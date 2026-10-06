import { atom, read, update } from "claude-code";
import type { EngineInterface, Register } from "claude-code";

import type { CheckId } from "../core/events.ts";
import {
  CHECK_IDS,
  collectPackageSnapshot,
  isCheckId,
  parseCheckIds,
  runCheck,
} from "../core/run-check.ts";
import {
  collectGitSnapshot,
  type GitSnapshot,
  type ProcessRunner,
} from "../core/snapshot.ts";
import type { LedgerEvent } from "../core/events.ts";
import {
  applyEvent,
  compatible,
  initialState,
  type LedgerState,
} from "../core/verification-state.ts";
import { buildLedgerView, formatLedger } from "../ui/verification-pane.ts";

const PANE_ID = "verification-ledger";
const STATUS_TOOL = "mcp__verification-ledger__status";
const RUN_TOOL = "mcp__verification-ledger__run";

// Held by the session, not the module, so a hot reload keeps the ledger.
const ledger = atom(
  { plugin: "verification-ledger", key: "ledger" } as const,
  initialState(),
);

// Every read and write goes through `compatible`, so a ledger that an
// older version of the plugin left in the session is never used.
async function current($: EngineInterface): Promise<LedgerState> {
  return compatible(await read($, ledger));
}

function record($: EngineInterface, event: LedgerEvent): Promise<unknown> {
  return update($, ledger, (state) => applyEvent(compatible(state), event));
}

// The directory a verify command typed by the person last covered, and the
// only one the run tool may start scripts in. It is held here and not in
// the ledger, which a command from any origin rewrites and which session
// state exposes to other plugins. It is kept per session, so one session's
// approval opens nothing in another that shares this module. A reload
// clears it, and the run tool then refuses until the person runs a verify
// command again.
const approved = new Map<string, string>();

async function approve($: EngineInterface, directory: string): Promise<void> {
  approved.set(await $.session.id(), directory);
}

// Only the person's own message counts: Enter at the prompt, or their
// message through Remote Control. A command started by a plugin, a peer
// session, a schedule or the SDK does not.
function fromPerson(e: { origin?: { kind: string } }): boolean {
  return e.origin?.kind === "composer" || e.origin?.kind === "bridge";
}

let collecting = false;
let running = false;
let refreshQueued = false;

// Collects a snapshot and records it, or records why it could not be taken.
// With a `scope` it snapshots that directory; without one it finds the
// package the session is in.
async function observeSnapshot(
  $: EngineInterface,
  scope?: string,
): Promise<{ snapshot: GitSnapshot } | { message: string }> {
  const run: ProcessRunner = (argv, options) => $.process.run(argv, options);

  try {
    const snapshot =
      scope === undefined
        ? (
            await collectPackageSnapshot({
              run,
              cwd: () => $.session.cwd(),
              exists: (path) => $.fs.exists(path),
            })
          ).snapshot
        : await collectGitSnapshot(run, scope);

    await record($, {
      type: "snapshot.observed",
      scope: snapshot.scope,
      fingerprint: snapshot.fingerprint,
      untrackedPaths: snapshot.untrackedPath,
      tree: snapshot.tree,
      files: snapshot.files,
    });

    return { snapshot };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    await record($, {
      type: "snapshot.failed",
      message,
    });

    return { message };
  }
}

// Observes the tree again after something may have changed it. It waits
// its turn behind a running snapshot or check run.
//
// It runs Git only in the directory the last /verify-snapshot or
// /verify-run covered, never wherever the session is now, so no Git
// command runs unasked in a repository the person has not pointed it at.
async function refreshSnapshot($: EngineInterface): Promise<void> {
  const { scope } = await current($);

  if (scope === null) {
    return;
  }

  if (collecting || running) {
    refreshQueued = true;
    return;
  }

  collecting = true;

  try {
    do {
      refreshQueued = false;
      await observeSnapshot($, scope);
    } while (refreshQueued);
  } finally {
    collecting = false;
  }
}

function refreshIfQueued($: EngineInterface): void {
  if (refreshQueued) {
    void refreshSnapshot($).catch(() => {});
  }
}

// Takes a snapshot of the package the session is in and reports it with
// the ledger.
async function snapshotReport(
  $: EngineInterface,
  byPerson: boolean,
): Promise<string> {
  if (collecting) {
    return "Snapshot collection is already running.";
  }

  collecting = true;

  try {
    const observed = await observeSnapshot($);

    if ("message" in observed) {
      return `Snapshot collection failed: ${observed.message}`;
    }

    const { snapshot } = observed;

    if (byPerson) {
      await approve($, snapshot.scope);
    }

    return [
      `Repository: ${snapshot.repositoryRoot}`,
      `Scope: ${snapshot.scope}`,
      `HEAD: ${snapshot.head}`,
      `Fingerprint: ${snapshot.fingerprint}`,
      "",
      formatLedger(await current($)),
    ].join("\n");
  } finally {
    collecting = false;
    refreshIfQueued($);
  }
}

// Reports the ledger without starting anything the person has not asked
// for: it refreshes only the directory a verify command already covered,
// and before any has run it takes no snapshot at all.
async function statusReport($: EngineInterface): Promise<string> {
  await refreshSnapshot($);

  const state = await current($);

  return [
    state.scope === null
      ? "No snapshot has been taken in this session, so nothing is verified."
      : `Scope: ${state.scope}`,
    "",
    formatLedger(state),
  ].join("\n");
}

// Runs the checks and reports each outcome with the ledger. They run in
// the package the session is in, or only in `pinned` when one is given.
// With `byPerson`, the directory they covered becomes the run tool's.
async function runReport(
  $: EngineInterface,
  checkIds: readonly CheckId[],
  { pinned, byPerson }: { pinned?: string; byPerson?: boolean } = {},
): Promise<string> {
  if (running) {
    return "Verification checks are already running.";
  }

  running = true;

  try {
    const lines: string[] = [];

    for (const checkId of checkIds) {
      const outcome = await runCheck(checkId, {
        run: (argv, options) => $.process.run(argv, options),
        cwd: () => $.session.cwd(),
        pinned,
        exists: (path) => $.fs.exists(path),
        read: (path) => $.fs.read(path),
        now: () => $.clock.now(),
        emit: async (event) => {
          if (byPerson && event.type === "snapshot.observed") {
            await approve($, event.scope);
          }

          await record($, event);
        },
      });

      lines.push(
        "error" in outcome
          ? `${checkId}: ${outcome.error}`
          : "skipped" in outcome
            ? `${checkId}: ${outcome.skipped}`
            : `${checkId}: exit ${outcome.exitCode}`,
      );
    }

    return [...lines, "", formatLedger(await current($))].join("\n");
  } finally {
    running = false;
    refreshIfQueued($);
  }
}

export const register: Register = (on) => {
  on("session.start", async ($, e, next) => {
    await $.command.register({
      name: "verify-summary",
      description: "Show the last observed verification state",
    });

    await $.command.register({
      name: "verify-snapshot",
      description: "Collect a Git working-tree fingerprint",
    });

    await $.command.register({
      name: "verify-run",
      description: "Run typecheck, tests, and lint, or the checks named",
    });

    await $.command.register({
      name: "verify-ledger",
      description: "Open the styled Verification Ledger pane",
    });

    await $.tool.register({
      name: "status",
      description:
        "Reports whether this project's typecheck, tests, and lint have " +
        "passed on the code exactly as it is now. Each is PASS, FAIL, " +
        "STALE (files changed since it ran), NOT RUN, NOT CONFIGURED, " +
        "ERROR, or UNKNOWN. Only PASS is evidence that a check holds. " +
        "Call this before telling the user that the code typechecks, " +
        "lints, builds, or passes its tests. Runs no check, and reports " +
        "UNKNOWN until the user or the run tool has run one.",
    });

    await $.tool.register({
      name: "run",
      description:
        "Runs this project's typecheck, test, and lint scripts, or only " +
        "the ones named, and records each result against the current " +
        "working tree. Returns the status of each check and the last " +
        "output lines of any that failed. Use it when a status is not " +
        "PASS and current evidence is needed. It runs only in the " +
        "directory where the user has already run a verify command, and " +
        "only when their permission settings allow this tool.",
      inputSchema: {
        type: "object",
        properties: {
          checks: {
            type: "array",
            items: { type: "string", enum: ["typecheck", "tests", "lint"] },
            description: "The checks to run. Omit to run all three.",
          },
        },
      },
    });

    return next(e);
  });

  on("command.run", { command: "verify-summary" }, async ($) => {
    return {
      text:
        "Verification Ledger scaffold loaded.\n" +
        "Summary reflects the last collected snapshot.\n\n" +
        formatLedger(await current($)),
    };
  });

  on("command.run", { command: "verify-snapshot" }, async ($, e) => {
    return { text: await snapshotReport($, fromPerson(e)) };
  });

  on("command.run", { command: "verify-run" }, async ($, e) => {
    let checkIds;

    try {
      checkIds = parseCheckIds(e.args);
    } catch (error) {
      return { text: error instanceof Error ? error.message : String(error) };
    }

    return {
      text: await runReport($, checkIds, { byPerson: fromPerson(e) }),
    };
  });

  // The ledger, for the model. Only a PASS row is evidence that a check
  // holds for the code as it is, so these let it look before it says.
  //
  // A hook that answers a tool call does so before the engine's permission
  // check, which sits beneath it. So neither tool may do unasked what the
  // person has not allowed: the status tool starts nothing new, and the run
  // tool asks for the engine's decision itself.
  //
  // The run tool works only in the directory a verify command the person
  // typed already covered, and uses a package.json only if one sits
  // directly in it. The model can move the session elsewhere, and must not
  // be able to pick where a project's scripts run by doing so.
  on("tool.call", { tool: STATUS_TOOL }, async ($) => {
    return { result: await statusReport($) };
  });

  on("tool.call", { tool: RUN_TOOL }, async ($, e) => {
    const { checks } = e as { checks?: unknown };

    // The input is taken exactly as given or not at all, so what the
    // permission decision is asked about is what then runs.
    if (
      checks !== undefined &&
      !(Array.isArray(checks) && checks.every(isCheckId))
    ) {
      return {
        deny: `checks must be a list drawn from: ${CHECK_IDS.join(", ")}`,
      };
    }

    const pinned = approved.get(await $.session.id());

    if (pinned === undefined) {
      return {
        deny:
          "The user has not run a verify command in this session, so there " +
          "is no directory the checks may run in. Ask them to run /verify-run.",
      };
    }

    const verdict = await $.tool.check({
      tool: RUN_TOOL,
      input: checks === undefined ? {} : { checks },
    });

    if (verdict.decision === "deny") {
      return {
        deny: `Running the checks is not permitted${
          verdict.reason ? `: ${verdict.reason}` : "."
        }`,
      };
    }

    if (verdict.decision !== "allow") {
      return {
        deny:
          "Running the checks needs the user's permission. They can run " +
          `/verify-run themselves, or allow ${RUN_TOOL} in their permission ` +
          "settings.",
      };
    }

    return {
      result: await runReport(
        $,
        checks === undefined ? CHECK_IDS : [...new Set(checks)],
        { pinned },
      ),
    };
  }).catch(() => ({
    deny: "The run tool failed before it could check permission.",
  }));

  // A tool that may have written files can make a recorded result stale.
  // The plugin's own tools are answered by the hooks above and never reach
  // this one.
  // The refresh is awaited so the ledger is current by the time the tool
  // answers; time spent in Git does not count against the hook's budget.
  on("tool.call", async ($, e, next) => {
    const ran = await next(e);

    if (ran.deny === undefined && !ran.isReadOnly) {
      await refreshSnapshot($).catch(() => {});
    }

    return ran;
  }).catch(($, e, next) => next(e));

  // Files change outside Claude too: an editor, a pull, a branch switch.
  // Nothing reports those, so the tree is observed again each time a prompt
  // enters. The prompt goes in first and is not held up by Git.
  on("prompt.submit", async ($, e, next) => {
    const entered = await next(e);

    if (entered.drop === undefined) {
      await refreshSnapshot($).catch(() => {});
    }

    return entered;
  }).catch(($, e, next) => next(e));

  on("command.run", { command: "verify-ledger" }, async ($) => {
    await $.ui.open({
      id: PANE_ID,
      title: "Verification Ledger",
      focus: true,
      closeOnEscape: true,
    });

    return {};
  });

  on("ui.render", { component: "Pane" }, async ($, e, next) => {
    if (e.requestId !== PANE_ID) {
      return next(e);
    }

    const { Box, Text } = $.ui.resolve(e);
    const view = buildLedgerView(await current($));

    return Box({
      flexDirection: "column",
      padding: 1,
      borderStyle: "round",
      children: [
        Text({
          bold: true,
          children: [view.title],
        }),

        Text({
          dimColor: true,
          children: [view.snapshotLabel],
        }),

        Text({
          children: [" "],
        }),

        ...view.rows.map((row) =>
          Box({
            flexDirection: "row",
            columnGap: 2,
            children: [
              Text({
                color: row.color,
                children: [row.marker],
              }),

              Box({
                width: 12,
                children: [
                  Text({
                    children: [row.label],
                  }),
                ],
              }),

              Box({
                width: 14,
                children: [
                  Text({
                    color: row.color,
                    bold: row.status === "FAIL" || row.status === "ERROR",
                    children: [row.status],
                  }),
                ],
              }),

              ...(row.duration
                ? [
                    Text({
                      dimColor: true,
                      children: [row.duration],
                    }),
                  ]
                : []),
            ],
          }),
        ),

        Text({
          children: [" "],
        }),

        ...view.failures.flatMap((failure) => [
          Text({
            color: "red",
            bold: true,
            children: [failure.label],
          }),

          ...failure.lines.map((line) =>
            Text({
              children: [`  ${line}`],
            }),
          ),

          Text({
            children: [" "],
          }),
        ]),

        ...view.stale.flatMap((reason) => [
          Text({
            color: "yellow",
            bold: true,
            children: [reason.label],
          }),

          ...reason.lines.map((line) =>
            Text({
              children: [`  ${line}`],
            }),
          ),

          Text({
            children: [" "],
          }),
        ]),

        ...(view.untrackedLabel
          ? [
              Text({
                dimColor: true,
                children: [view.untrackedLabel],
              }),

              ...view.untrackedPaths.map((path) =>
                Text({
                  dimColor: true,
                  children: [`  ${path}`],
                }),
              ),

              Text({
                children: [" "],
              }),
            ]
          : []),

        ...(view.error
          ? [
              Text({
                color: "red",
                children: [`Snapshot error: ${view.error}`],
              }),
            ]
          : []),

        Text({
          dimColor: true,
          children: [view.hint],
        }),
      ],
    });
  });
};
