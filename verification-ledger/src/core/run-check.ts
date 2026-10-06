import type { CheckId, LedgerEvent } from "./events.ts";
import {
  collectGitSnapshot,
  findRepositoryPrefix,
  findRepositoryRoot,
  type GitSnapshot,
  type ProcessResult,
  type ProcessRunner,
} from "./snapshot.ts";

// The package.json script each check runs.
export const CHECK_SCRIPTS: Record<CheckId, string> = {
  typecheck: "typecheck",
  tests: "test",
  lint: "lint",
};

export const CHECK_IDS = Object.keys(CHECK_SCRIPTS) as CheckId[];

export function isCheckId(value: unknown): value is CheckId {
  return CHECK_IDS.some((checkId) => checkId === value);
}

// The only programs a check may start. package.json can pick among them
// but cannot name another.
const MANAGERS = ["npm", "pnpm", "yarn", "bun"] as const;

type Manager = (typeof MANAGERS)[number];

const LOCKFILES: ReadonlyArray<readonly [string, Manager]> = [
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["package-lock.json", "npm"],
];

// The longest run $.process.run allows.
const CHECK_TIMEOUT_MS = 600_000;

const OUTPUT_TAIL_LINES = 20;

export interface RunCheckDependencies {
  run: ProcessRunner;
  cwd: () => string | Promise<string>;
  // When set, the one directory whose package.json may be used. Nothing
  // is searched for, from the session's directory or above this one.
  pinned?: string;
  exists: (path: string) => boolean | Promise<boolean>;
  read: (path: string) => string | Promise<string>;
  now: () => number | Promise<number>;
  emit: (event: LedgerEvent) => void | Promise<void>;
}

export type CheckOutcome =
  | { checkId: CheckId; exitCode: number }
  | { checkId: CheckId; skipped: string }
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

// Searches from the session's directory up to the repository root. The
// candidates are built from Git's own root and prefix, so a session path
// that reaches the repository through a symlink cannot lead above the root.
export async function findPackageDirectory(
  repositoryRoot: string,
  prefix: string,
  exists: RunCheckDependencies["exists"],
): Promise<string | undefined> {
  const base = repositoryRoot.replace(/\/$/, "");
  const segments = prefix.split("/").filter(Boolean);

  for (let depth = segments.length; depth >= 0; depth -= 1) {
    const directory = [base, ...segments.slice(0, depth)].join("/");

    if (await exists(`${directory}/package.json`)) {
      return directory || "/";
    }
  }

  return undefined;
}

export interface PackageSnapshot {
  snapshot: GitSnapshot;
  start: string;
  packageDirectory: string | undefined;
}

// Snapshots the package the session is in, or the whole repository when
// no package.json is found. With `pinned` it snapshots that directory and
// uses a package.json only if one sits directly in it.
export async function collectPackageSnapshot({
  run,
  cwd,
  pinned,
  exists,
}: Pick<
  RunCheckDependencies,
  "run" | "cwd" | "pinned" | "exists"
>): Promise<PackageSnapshot> {
  if (pinned !== undefined) {
    return {
      snapshot: await collectGitSnapshot(run, pinned),
      start: pinned,
      packageDirectory: (await exists(`${pinned}/package.json`))
        ? pinned
        : undefined,
    };
  }

  const start = await cwd();
  const repositoryRoot = await findRepositoryRoot(run, start);
  const packageDirectory = await findPackageDirectory(
    repositoryRoot,
    await findRepositoryPrefix(run, start),
    exists,
  );

  return {
    snapshot: await collectGitSnapshot(run, packageDirectory ?? repositoryRoot),
    start,
    packageDirectory,
  };
}

async function findManager(
  manifest: Record<string, unknown>,
  packageDirectory: string,
  repositoryRoot: string,
  exists: RunCheckDependencies["exists"],
): Promise<Manager> {
  const declared =
    typeof manifest.packageManager === "string"
      ? manifest.packageManager.split("@")[0]
      : undefined;

  const named = MANAGERS.find((manager) => manager === declared);

  if (named) {
    return named;
  }

  // The lockfile of a workspace sits above its packages.
  for (
    let directory = packageDirectory;
    directory.length >= repositoryRoot.length;
    directory = directory.slice(0, directory.lastIndexOf("/"))
  ) {
    for (const [lockfile, manager] of LOCKFILES) {
      if (await exists(`${directory}/${lockfile}`)) {
        return manager;
      }
    }
  }

  return "npm";
}

// The command for a check, or why the package has none. Throws when the
// package.json cannot be read.
async function findCheckCommand(
  checkId: CheckId,
  packageDirectory: string,
  repositoryRoot: string,
  { exists, read }: Pick<RunCheckDependencies, "exists" | "read">,
): Promise<{ argv: readonly string[] } | { skipped: string }> {
  const manifestPath = `${packageDirectory}/package.json`;
  let manifest: unknown;

  try {
    manifest = JSON.parse(await read(manifestPath));
  } catch {
    throw new Error(`Cannot parse ${manifestPath}`);
  }

  if (typeof manifest !== "object" || manifest === null) {
    throw new Error(`Cannot parse ${manifestPath}`);
  }

  const { scripts } = manifest as { scripts?: unknown };
  const script = CHECK_SCRIPTS[checkId];

  if (
    typeof scripts !== "object" ||
    scripts === null ||
    !Object.hasOwn(scripts, script) ||
    typeof (scripts as Record<string, unknown>)[script] !== "string"
  ) {
    return { skipped: `no "${script}" script in ${manifestPath}` };
  }

  const manager = await findManager(
    manifest as Record<string, unknown>,
    packageDirectory,
    repositoryRoot,
    exists,
  );

  return { argv: [manager, "run", script] };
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
  { run, cwd, pinned, exists, read, now, emit }: RunCheckDependencies,
): Promise<CheckOutcome> {
  let before: GitSnapshot;
  let start: string;
  let packageDirectory: string | undefined;

  try {
    ({
      snapshot: before,
      start,
      packageDirectory,
    } = await collectPackageSnapshot({ run, cwd, pinned, exists }));
  } catch (error) {
    const message = messageOf(error);
    await emit({ type: "snapshot.failed", message });
    return { checkId, error: message };
  }

  await emit({
    type: "snapshot.observed",
    scope: before.scope,
    fingerprint: before.fingerprint,
    untrackedPaths: before.untrackedPath,
    tree: before.tree,
    files: before.files,
  });
  let command: Awaited<ReturnType<typeof findCheckCommand>> | Error;

  try {
    if (packageDirectory === undefined) {
      throw new Error(
        pinned === undefined
          ? `No package.json found in ${start} or above it`
          : `No package.json found in ${start}`,
      );
    }

    command = await findCheckCommand(
      checkId,
      packageDirectory,
      before.repositoryRoot,
      { exists, read },
    );
  } catch (error) {
    command = error instanceof Error ? error : new Error(String(error));
  }

  if (!(command instanceof Error) && "skipped" in command) {
    await emit({
      type: "check.unconfigured",
      checkId,
      fingerprint: before.fingerprint,
    });

    return { checkId, skipped: command.skipped };
  }

  await emit({
    type: "check.started",
    checkId,
    fingerprint: before.fingerprint,
    tree: before.tree,
    files: before.files,
    startedAt: await now(),
  });

  let exitCode: number;
  let outputTail: string[];

  try {
    if (command instanceof Error) {
      throw command;
    }

    const result = await run(command.argv, {
      cwd: packageDirectory,
      timeoutMs: CHECK_TIMEOUT_MS,
    });

    exitCode = result.exitCode;
    outputTail = outputTailOf(result);
  } catch (error) {
    const message = messageOf(error);
    await emit({
      type: "check.errored",
      checkId,
      message,
      finishedAt: await now(),
    });
    return { checkId, error: message };
  }

  let after: GitSnapshot;

  try {
    after = await collectGitSnapshot(run, before.scope);
  } catch (error) {
    // Without a fingerprint the result cannot be tied to a tree.
    const message = messageOf(error);
    await emit({
      type: "check.errored",
      checkId,
      message,
      finishedAt: await now(),
    });
    await emit({ type: "snapshot.failed", message });
    return { checkId, error: message };
  }

  await emit({
    type: "check.finished",
    checkId,
    fingerprintAfter: after.fingerprint,
    untrackedPaths: after.untrackedPath,
    tree: after.tree,
    files: after.files,
    exitCode,
    outputTail,
    finishedAt: await now(),
  });

  return { checkId, exitCode };
}
