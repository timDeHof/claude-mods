import type { CheckId, LedgerEvent } from "./events.ts";
import {
  collectGitSnapshot,
  type ProcessResult,
  type ProcessRunner,
} from "./snapshot.ts";

export const CHECK_COMMANDS: Record<CheckId, readonly string[]> = {
  typecheck: ["npm", "run", "typecheck"],
  tests: ["npm", "run", "test"],
  lint: ["npm", "run", "lint"],
};

const CHECK_IDS = Object.keys(CHECK_COMMANDS) as CheckId[];

// The longest run $.process.run allows.
const CHECK_TIMEOUT_MS = 600_000;

const OUTPUT_TAIL_LINES = 20;

export interface RunCheckDependencies {
  run: ProcessRunner;
  cwd: () => string | Promise<string>;
  exists: (path: string) => boolean | Promise<boolean>;
  now: () => number | Promise<number>;
  emit: (event: LedgerEvent) => void;
}

export type CheckOutcome =
  | { checkId: CheckId; exitCode: number }
  | { checkId: CheckId; error: string };

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function outputTailOf({ stdout, stderr }: ProcessResult): string[] {
  return [stdout, stderr]
    .map((stream) => stream.trimEnd())
    .filter(Boolean)
    .flatMap((stream) => stream.split(/\r?\n/))
    .slice(-OUTPUT_TAIL_LINES);
}

function parentOf(directory: string): string | undefined {
  const cut = Math.max(
    directory.lastIndexOf("/"),
    directory.lastIndexOf("\\"),
  );

  if (cut < 0 || cut === directory.length - 1) {
    return undefined;
  }

  // Keep the separator when the parent is a root: "/" or "C:\".
  const isRoot = cut === 0 || /^[A-Za-z]:$/.test(directory.slice(0, cut));

  return directory.slice(0, isRoot ? cut + 1 : cut);
}

export async function findPackageDirectory(
  start: string,
  repositoryRoot: string,
  exists: RunCheckDependencies["exists"],
): Promise<string | undefined> {
  const separator = start.includes("/") ? "/" : "\\";

  for (
    let directory: string | undefined = start;
    directory !== undefined;
    directory = directory === repositoryRoot ? undefined : parentOf(directory)
  ) {
    const manifest = /[\\/]$/.test(directory)
      ? `${directory}package.json`
      : `${directory}${separator}package.json`;

    if (await exists(manifest)) {
      return directory;
    }
  }

  return undefined;
}

export function parseCheckIds(args: string): CheckId[] {
  const names = args.split(/\s+/).filter(Boolean);

  if (names.length === 0) {
    return [...CHECK_IDS];
  }

  for (const name of names) {
    if (!CHECK_IDS.includes(name as CheckId)) {
      throw new Error(
        `Unknown check: ${name}. Expected one of: ${CHECK_IDS.join(", ")}`,
      );
    }
  }

  return [...new Set(names as CheckId[])];
}

export async function runCheck(
  checkId: CheckId,
  { run, cwd, exists, now, emit }: RunCheckDependencies,
): Promise<CheckOutcome> {
  let fingerprintBefore: string;
  let repositoryRoot: string;
  let untrackedBefore: string[];

  try {
    ({
      fingerprint: fingerprintBefore,
      repositoryRoot,
      untrackedPath: untrackedBefore,
    } = await collectGitSnapshot(run));
  } catch (error) {
    const message = messageOf(error);
    emit({ type: "snapshot.failed", message });
    return { checkId, error: message };
  }

  emit({
    type: "snapshot.observed",
    fingerprint: fingerprintBefore,
    untrackedPaths: untrackedBefore,
  });
  emit({
    type: "check.started",
    checkId,
    fingerprint: fingerprintBefore,
    startedAt: await now(),
  });

  let exitCode: number;
  let outputTail: string[];

  try {
    const start = await cwd();
    const packageDirectory = await findPackageDirectory(
      start,
      repositoryRoot,
      exists,
    );

    if (packageDirectory === undefined) {
      throw new Error(`No package.json found in ${start} or above it`);
    }

    const result = await run(CHECK_COMMANDS[checkId], {
      cwd: packageDirectory,
      timeoutMs: CHECK_TIMEOUT_MS,
    });

    exitCode = result.exitCode;
    outputTail = outputTailOf(result);
  } catch (error) {
    const message = messageOf(error);
    emit({
      type: "check.errored",
      checkId,
      message,
      finishedAt: await now(),
    });
    return { checkId, error: message };
  }

  let fingerprintAfter: string;
  let untrackedAfter: string[];

  try {
    ({ fingerprint: fingerprintAfter, untrackedPath: untrackedAfter } =
      await collectGitSnapshot(run));
  } catch (error) {
    // Without a fingerprint the result cannot be tied to a tree.
    const message = messageOf(error);
    emit({
      type: "check.errored",
      checkId,
      message,
      finishedAt: await now(),
    });
    emit({ type: "snapshot.failed", message });
    return { checkId, error: message };
  }

  emit({
    type: "check.finished",
    checkId,
    fingerprintAfter,
    untrackedPaths: untrackedAfter,
    exitCode,
    outputTail,
    finishedAt: await now(),
  });

  return { checkId, exitCode };
}
