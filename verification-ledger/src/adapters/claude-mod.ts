import type { Register } from "claude-code";

import {
  collectPackageSnapshot,
  parseCheckIds,
  runCheck,
} from "../core/run-check.ts";
import { applyEvent, initialState } from "../core/verification-state.ts";
import { buildLedgerView, formatLedger } from "../ui/verification-pane.ts";

const PANE_ID = "verification-ledger";

let state = initialState();
let collecting = false;
let running = false;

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

  on("command.run", { command: "verify-summary" }, async () => {
    return {
      text:
        "Verification Ledger scaffold loaded.\n" +
        "Summary reflects the last collected snapshot.\n\n" +
        formatLedger(state),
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
      const { snapshot } = await collectPackageSnapshot({
        run: (argv, options) => $.process.run(argv, options),
        cwd: () => $.session.cwd(),
        exists: (path) => $.fs.exists(path),
      });

      state = applyEvent(state, {
        type: "snapshot.observed",
        fingerprint: snapshot.fingerprint,
        untrackedPaths: snapshot.untrackedPath,
        tree: snapshot.tree,
        files: snapshot.files,
      });

      $.ui.invalidate("ui.render");

      return {
        text: [
          `Repository: ${snapshot.repositoryRoot}`,
          `Scope: ${snapshot.scope}`,
          `HEAD: ${snapshot.head}`,
          `Fingerprint: ${snapshot.fingerprint}`,
          "",
          formatLedger(state),
        ].join("\n"),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      state = applyEvent(state, {
        type: "snapshot.failed",
        message,
      });

      $.ui.invalidate("ui.render");

      return {
        text: `Snapshot collection failed: ${message}`,
      };
    } finally {
      collecting = false;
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
          now: () => $.clock.now(),
          emit: (event) => {
            state = applyEvent(state, event);
            $.ui.invalidate("ui.render");
          },
        });

        lines.push(
          "error" in outcome
            ? `${checkId}: ${outcome.error}`
            : `${checkId}: exit ${outcome.exitCode}`,
        );
      }

      return {
        text: [...lines, "", formatLedger(state)].join("\n"),
      };
    } finally {
      running = false;
    }
  });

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
    const view = buildLedgerView(state);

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

              Text({
                color: row.color,
                bold: row.status === "FAIL" || row.status === "ERROR",
                children: [row.status],
              }),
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
