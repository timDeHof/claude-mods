import type { Color } from "claude-code";
import type { CheckId } from "../core/events.ts";
import {
  staleReasonOf,
  statusOf,
  type CheckStatus,
  type LedgerState,
} from "../core/verification-state.ts";

interface CheckDefinition {
  id: CheckId;
  label: string;
}

const CHECKS: readonly CheckDefinition[] = [
  { id: "typecheck", label: "Typecheck" },
  { id: "tests", label: "Tests" },
  { id: "lint", label: "Lint" },
];

export interface StatusAppearance {
  color: Color;
  marker: string;
}

const STATUS_APPEARANCE: Record<CheckStatus, StatusAppearance> = {
  PASS: { color: "green", marker: "+" },
  FAIL: { color: "red", marker: "!" },
  STALE: { color: "yellow", marker: "~" },
  RUNNING: { color: "cyan", marker: ">" },
  ERROR: { color: "red", marker: "!" },
  "NOT CONFIGURED": { color: "gray", marker: "-" },
  UNKNOWN: { color: "gray", marker: "?" },
  "NOT RUN": { color: "gray", marker: "-" },
};

export interface LedgerRow extends StatusAppearance {
  id: CheckId;
  label: string;
  status: CheckStatus;
  duration: string | null;
}

export interface LedgerFailure {
  id: CheckId;
  label: string;
  lines: string[];
}

export interface LedgerStaleReason {
  label: string;
  lines: string[];
}

export interface LedgerView {
  title: string;
  snapshotLabel: string;
  rows: LedgerRow[];
  failures: LedgerFailure[];
  stale: LedgerStaleReason[];
  untrackedLabel: string | null;
  untrackedPaths: string[];
  error: string | null;
  hint: string;
}

export function formatDuration(milliseconds: number): string {
  if (milliseconds < 1000) {
    return `${Math.round(milliseconds)}ms`;
  }

  const seconds = milliseconds / 1000;

  if (Number(seconds.toFixed(1)) < 60) {
    return `${seconds.toFixed(1)}s`;
  }

  const total = Math.round(seconds);

  return `${Math.floor(total / 60)}m ${String(total % 60).padStart(2, "0")}s`;
}

const TIMED_STATUSES: readonly CheckStatus[] = ["PASS", "FAIL", "STALE", "ERROR"];

// How long the check's last run took, once it has ended.
function durationOf(state: LedgerState, id: CheckId): string | null {
  const record = state.checks[id];

  if (
    record?.finishedAt === undefined ||
    !TIMED_STATUSES.includes(statusOf(state, id))
  ) {
    return null;
  }

  return formatDuration(Math.max(0, record.finishedAt - record.startedAt));
}

const ANSI_SEQUENCE = new RegExp(
  `${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`,
  "g",
);

// Check output and file names come from the repository. Left as they are,
// a newline or escape sequence in one could draw a fake status row.
function printable(text: string): string {
  return text
    .replace(ANSI_SEQUENCE, "")
    .replaceAll("\t", "  ")
    .replace(/\p{Cc}/gu, "\uFFFD");
}

function untrackedOf(state: LedgerState): string[] {
  return state.untrackedPaths.map(printable);
}

function failuresOf(state: LedgerState): LedgerFailure[] {
  return CHECKS.flatMap(({ id, label }) => {
    const lines = (state.checks[id]?.outputTail ?? []).map(printable);

    return statusOf(state, id) === "FAIL" && lines.length > 0
      ? [{ id, label: `${label} output:`, lines }]
      : [];
  });
}

// One entry per distinct set of changes, so checks that went stale
// together share a single list.
function staleOf(state: LedgerState): LedgerStaleReason[] {
  const groups = new Map<string, { labels: string[]; lines: string[] }>();

  for (const { id, label } of CHECKS) {
    const reason = staleReasonOf(state, id);

    if (!reason) continue;

    const lines = [
      ...(reason.treeChanged ? ["(committed files)"] : []),
      ...reason.paths.map(printable),
    ];

    const key = JSON.stringify(lines);
    const group = groups.get(key) ?? { labels: [], lines };

    group.labels.push(label);
    groups.set(key, group);
  }

  return [...groups.values()].map(({ labels, lines }) => ({
    label: `Changed since ${labels.join(", ")} ran:`,
    lines: lines.length > 0 ? lines : ["(not identified)"],
  }));
}

/**
 * Plain-text output for /verify-summary command. This is a simple text representation of the verification ledger state, suitable for display in a console or log.
 * @param state
 * @returns
 */
export function formatLedger(state: LedgerState): string {
  const lines = CHECKS.map(({ id, label }) => {
    const status = statusOf(state, id);
    const duration = durationOf(state, id);

    return duration
      ? `${label.padEnd(12)} ${status.padEnd(5)}  ${duration}`
      : `${label.padEnd(12)} ${status}`;
  });

  for (const failure of failuresOf(state)) {
    lines.push("", failure.label);
    lines.push(...failure.lines.map((line) => `  ${line}`));
  }

  for (const reason of staleOf(state)) {
    lines.push("", reason.label);
    lines.push(...reason.lines.map((line) => `  ${line}`));
  }

  if (state.currentFingerprint) {
    lines.push("", `Untracked files: ${state.untrackedPaths.length}`);
    lines.push(...untrackedOf(state).map((path) => `  ${path}`));
  }

  if (state.snapshotError) {
    lines.push(`Snapshot error: ${state.snapshotError}`);
  }

  return lines.join("\n");
}
/**
 * Presentation data for the pane renderer. This function transforms the internal ledger state into a structured view that can be rendered in a styled pane, including titles, labels, rows with status indicators, and hints for user interaction.
 *
 * Claude UI calls remain in src/adapters/claude-mod.ts, but this function is responsible for preparing the data for those calls.
 * @param state
 * @returns
 */
export function buildLedgerView(state: LedgerState): LedgerView {
  return {
    title: "Verification Ledger",
    snapshotLabel: state.currentFingerprint
      ? `Snapshot: ${state.currentFingerprint.slice(0, 12)}`
      : "Snapshot: not collected",
    rows: CHECKS.map(({ id, label }): LedgerRow => {
      const status = statusOf(state, id);

      return {
        id,
        label,
        status,
        duration: durationOf(state, id),
        ...STATUS_APPEARANCE[status],
      };
    }),
    failures: failuresOf(state),
    stale: staleOf(state),
    untrackedLabel: state.currentFingerprint
      ? `Untracked files: ${state.untrackedPaths.length}`
      : null,
    untrackedPaths: untrackedOf(state),
    error: state.snapshotError,
    hint: "/verify-run to run checks • /verify-snapshot to refresh • /verify-summary for text",
  };
}
