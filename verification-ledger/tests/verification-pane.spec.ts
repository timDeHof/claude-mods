import { describe, expect, it } from "vitest";

import type { CheckId } from "../src/core/events.ts";
import {
  applyEvent,
  initialState,
  type LedgerState,
} from "../src/core/verification-state.ts";
import {
  buildLedgerView,
  formatDuration,
  formatLedger,
} from "../src/ui/verification-pane.ts";

function observed(untrackedPaths: string[]) {
  return applyEvent(initialState(), {
    type: "snapshot.observed",
    scope: "/fixture/project",
    fingerprint: "snapshot-a",
    untrackedPaths,
    tree: "tree-a",
    files: {},
  });
}

function finished(
  exitCode: number,
  outputTail: string[],
  finishedAt = 2000,
): LedgerState {
  const started = applyEvent(observed([]), {
    type: "check.started",
    checkId: "tests",
    fingerprint: "snapshot-a",
    tree: "tree-a",
    files: {},
    startedAt: 1000,
  });

  return applyEvent(started, {
    type: "check.finished",
    checkId: "tests",
    fingerprintAfter: "snapshot-a",
    untrackedPaths: [],
    tree: "tree-a",
    files: {},
    exitCode,
    outputTail,
    finishedAt,
  });
}

function stale(
  checkIds: CheckId[],
  files: Record<string, string>,
  tree = "tree-a",
): LedgerState {
  let state = observed([]);

  for (const checkId of checkIds) {
    state = applyEvent(state, {
      type: "check.started",
      checkId,
      fingerprint: "snapshot-a",
      tree: "tree-a",
      files: {},
      startedAt: 1000,
    });

    state = applyEvent(state, {
      type: "check.finished",
      checkId,
      fingerprintAfter: "snapshot-a",
      untrackedPaths: [],
      tree: "tree-a",
      files: {},
      exitCode: 0,
      outputTail: [],
      finishedAt: 2000,
    });
  }

  return applyEvent(state, {
    type: "snapshot.observed",
    scope: "/fixture/project",
    fingerprint: "snapshot-b",
    untrackedPaths: [],
    tree,
    files,
  });
}

describe("formatDuration", () => {
  it.each([
    [0, "0ms"],
    [850, "850ms"],
    [1000, "1.0s"],
    [12_340, "12.3s"],
    [59_960, "1m 00s"],
    [125_400, "2m 05s"],
  ])("formats %d ms as %s", (milliseconds, text) => {
    expect(formatDuration(milliseconds)).toBe(text);
  });
});

describe("formatLedger", () => {
  it("shows how long a finished check took", () => {
    expect(formatLedger(finished(0, [], 13_340))).toContain(
      "Tests        PASS   12.3s",
    );
    expect(formatLedger(finished(1, [], 1850))).toContain(
      "Tests        FAIL   850ms",
    );
  });

  it("shows no duration for a check that has not finished", () => {
    expect(formatLedger(observed([]))).toMatch(/^Tests        NOT RUN$/m);
  });

  it("names the files that made a check stale", () => {
    const text = formatLedger(stale(["tests"], { "src/a.ts": "1" }));

    expect(text).toContain("Tests        STALE");
    expect(text).toContain("Changed since Tests ran:\n  src/a.ts");
  });

  it("groups checks made stale by the same files", () => {
    const text = formatLedger(stale(["typecheck", "lint"], { "src/a.ts": "1" }));

    expect(text).toContain("Changed since Typecheck, Lint ran:\n  src/a.ts");
    expect(text.match(/src\/a\.ts/g)).toHaveLength(1);
  });

  it("says when new commits made a check stale", () => {
    const text = formatLedger(stale(["tests"], {}, "tree-b"));

    expect(text).toContain("Changed since Tests ran:\n  (committed files)");
  });

  it("cannot be spoofed by a newline in a changed path", () => {
    const text = formatLedger(stale(["tests"], { "x\nLint         PASS": "1" }));

    expect(text).toContain("  x\uFFFDLint         PASS");
  });

  it("prints the output of a failed check", () => {
    const text = formatLedger(finished(1, ["expected 1", "received 2"]));

    expect(text).toContain("Tests output:\n  expected 1\n  received 2");
  });

  it("cannot be spoofed by control characters in check output", () => {
    const text = formatLedger(
      finished(1, ["\u001b[31mred\u001b[0m", "one\rTests        PASS", "a\tb"]),
    );

    expect(text).toContain("  red\n  one\uFFFDTests        PASS\n  a  b");
    expect(text).not.toContain("\u001b");
    expect(text).not.toContain("\r");
  });

  it("cannot be spoofed by a newline in an untracked path", () => {
    const text = formatLedger(observed(["x\nTests        PASS"]));

    expect(text).toContain("  x\uFFFDTests        PASS");
    expect(text).not.toMatch(/^Tests\s+PASS$/m);
  });

  it("omits the output of a passing check", () => {
    const text = formatLedger(finished(0, ["all good"]));

    expect(text).not.toContain("Tests output:");
    expect(text).not.toContain("all good");
  });

  it("omits the output section when a failed check printed nothing", () => {
    expect(formatLedger(finished(1, []))).not.toContain("Tests output:");
  });

  it("lists the untracked paths of the snapshot", () => {
    const text = formatLedger(observed(["notes.md", "src/new.ts"]));

    expect(text).toContain("Untracked files: 2\n  notes.md\n  src/new.ts");
  });

  it("reports zero untracked files for a clean snapshot", () => {
    expect(formatLedger(observed([]))).toContain("Untracked files: 0");
  });

  it("omits untracked files before a snapshot exists", () => {
    expect(formatLedger(initialState())).not.toContain("Untracked files");
  });
});

describe("buildLedgerView", () => {
  it("exposes each row's duration to the pane", () => {
    const rows = buildLedgerView(finished(0, [], 13_340)).rows;

    expect(rows.map((row) => row.duration)).toEqual([null, "12.3s", null]);
  });

  it("exposes the stale reasons to the pane", () => {
    expect(buildLedgerView(stale(["tests"], { "src/a.ts": "1" })).stale).toEqual([
      { label: "Changed since Tests ran:", lines: ["src/a.ts"] },
    ]);
  });

  it("exposes the output of failed checks to the pane", () => {
    expect(buildLedgerView(finished(1, ["received 2"])).failures).toEqual([
      { id: "tests", label: "Tests output:", lines: ["received 2"] },
    ]);
  });

  it("strips control characters from what the pane shows", () => {
    const view = buildLedgerView({
      ...finished(1, ["\u001b[1mbold\u001b[0m"]),
      untrackedPaths: ["x\ny"],
    });

    expect(view.failures[0]?.lines).toEqual(["bold"]);
    expect(view.untrackedPaths).toEqual(["x\uFFFDy"]);
  });

  it("has no failures when every check passes", () => {
    expect(buildLedgerView(finished(0, ["all good"])).failures).toEqual([]);
  });

  it("exposes the untracked paths to the pane", () => {
    const view = buildLedgerView(observed(["notes.md"]));

    expect(view.untrackedLabel).toBe("Untracked files: 1");
    expect(view.untrackedPaths).toEqual(["notes.md"]);
  });

  it("has no untracked label before a snapshot exists", () => {
    expect(buildLedgerView(initialState()).untrackedLabel).toBeNull();
  });
});
