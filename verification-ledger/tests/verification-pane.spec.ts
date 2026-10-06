import { describe, expect, it } from "vitest";

import {
  applyEvent,
  initialState,
  type LedgerState,
} from "../src/core/verification-state.ts";
import { buildLedgerView, formatLedger } from "../src/ui/verification-pane.ts";

function observed(untrackedPaths: string[]) {
  return applyEvent(initialState(), {
    type: "snapshot.observed",
    fingerprint: "snapshot-a",
    untrackedPaths,
  });
}

function finished(exitCode: number, outputTail: string[]): LedgerState {
  const started = applyEvent(observed([]), {
    type: "check.started",
    checkId: "tests",
    fingerprint: "snapshot-a",
    startedAt: 1000,
  });

  return applyEvent(started, {
    type: "check.finished",
    checkId: "tests",
    fingerprintAfter: "snapshot-a",
    untrackedPaths: [],
    exitCode,
    outputTail,
    finishedAt: 2000,
  });
}

describe("formatLedger", () => {
  it("prints the output of a failed check", () => {
    const text = formatLedger(finished(1, ["expected 1", "received 2"]));

    expect(text).toContain("Tests output:\n  expected 1\n  received 2");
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
  it("exposes the output of failed checks to the pane", () => {
    expect(buildLedgerView(finished(1, ["received 2"])).failures).toEqual([
      { id: "tests", label: "Tests output:", lines: ["received 2"] },
    ]);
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
