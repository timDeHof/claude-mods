import { atom, read, update } from "claude-code";
import type { EngineInterface, Register } from "claude-code";

import {
  collectPackageSnapshot,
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

  on("command.run", { command: "verify-snapshot" }, async ($) => {
    if (collecting) {
      return {
        text: "Snapshot collection is already running.",
      };
    }

    collecting = true;

    try {
      const observed = await observeSnapshot($);

      if ("message" in observed) {
        return {
          text: `Snapshot collection failed: ${observed.message}`,
        };
      }

      const { snapshot } = observed;

      return {
        text: [
          `Repository: ${snapshot.repositoryRoot}`,
          `Scope: ${snapshot.scope}`,
          `HEAD: ${snapshot.head}`,
          `Fingerprint: ${snapshot.fingerprint}`,
          "",
          formatLedger(await current($)),
        ].join("\n"),
      };
    } finally {
      collecting = false;
      refreshIfQueued($);
    }
  });

  on("command.run", { command: "verify-run" }, async ($, e) => {
    if (running) {
      return {
        text: "Verification checks are already running.",
      };
    }

    let checkIds;

    try {
      checkIds = parseCheckIds(e.args);
    } catch (error) {
      return {
        text: error instanceof Error ? error.message : String(error),
      };
    }

    running = true;

    try {
      const lines: string[] = [];

      for (const checkId of checkIds) {
        const outcome = await runCheck(checkId, {
          run: (argv, options) => $.process.run(argv, options),
          cwd: () => $.session.cwd(),
          exists: (path) => $.fs.exists(path),
          read: (path) => $.fs.read(path),
          now: () => $.clock.now(),
          emit: async (event) => {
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

      return {
        text: [...lines, "", formatLedger(await current($))].join("\n"),
      };
    } finally {
      running = false;
      refreshIfQueued($);
    }
  });

  // A tool that may have written files can make a recorded result stale.
  // The refresh is awaited so the ledger is current by the time the tool
  // answers; time spent in Git does not count against the hook's budget.
  on("tool.call", async ($, e, next) => {
    const ran = await next(e);

    if (ran.deny === undefined && !ran.isReadOnly) {
      await refreshSnapshot($).catch(() => {});
    }

    return ran;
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
