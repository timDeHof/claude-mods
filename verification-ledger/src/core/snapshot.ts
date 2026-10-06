export interface ProcessResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  isStdoutTruncated?: boolean;
  isStderrTruncated?: boolean;
}

export interface ProcessOptions {
  cwd?: string;
  timeoutMs?: number;
}

export type ProcessRunner = (
  argv: readonly string[],
  options?: ProcessOptions,
) => Promise<ProcessResult>;

export interface SnapshotMaterial {
  repositoryRoot: string;
  head: string;
  trackedDiff: string;
  untracked: Array<{ path: string; hash: string }>;
}

export interface GitSnapshot {
  repositoryRoot: string;
  head: string;
  fingerprint: string;
  untrackedCount: number;
  untrackedPath: string[];
}

function checkedOutput(result: ProcessResult, operation: string): string {
  if (result.exitCode !== 0) {
    throw new Error(
      `${operation} failed: ${
        result.stderr.trim() || `exit ${result.exitCode}`
      }`,
    );
  }

  // Never fingerprint an incomplete process response.
  if (result.isStdoutTruncated || result.isStderrTruncated) {
    throw new Error(`${operation} produced truncated output`);
  }

  return result.stdout;
}

function removeFinalLineEnding(value: string): string {
  return value.replace(/\r?\n$/, "");
}

export async function collectGitSnapshot(
  run: ProcessRunner,
  cwd?: string,
): Promise<GitSnapshot> {
  const repositoryRoot = removeFinalLineEnding(
    checkedOutput(
      await run(["git", "rev-parse", "--show-toplevel"], {
        cwd,
        timeoutMs: 30_000,
      }),
      "Find repository root",
    ),
  );

  if (!repositoryRoot) {
    throw new Error("Git returned an empty repository root");
  }

  const options: ProcessOptions = {
    cwd: repositoryRoot,
    timeoutMs: 30_000,
  };

  const head = removeFinalLineEnding(
    checkedOutput(
      await run(["git", "rev-parse", "--verify", "HEAD"], options),
      "Read HEAD; the repository needs at least one commit",
    ),
  );

  const trackedDiff = checkedOutput(
    await run(
      [
        "git",
        "--no-pager",
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--binary",
        "--no-color",
        "--no-renames",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        "HEAD",
        "--",
      ],
      options,
    ),
    "Read tracked changes",
  );

  const pathsOutput = checkedOutput(
    await run(
      ["git", "ls-files", "--others", "--exclude-standard", "-z"],
      options,
    ),
    "List untracked files",
  );

  const paths = pathsOutput.split("\0").filter(Boolean).sort();
  const untracked: SnapshotMaterial["untracked"] = [];

  for (let offset = 0; offset < paths.length; offset += 64) {
    const batch = paths.slice(offset, offset + 64);

    const hashOutput = checkedOutput(
      await run(
        ["git", "hash-object", "--no-filters", "--", ...batch],
        options,
      ),
      "Hash untracked files",
    );

    const hashes = hashOutput.trim().split(/\r?\n/);

    if (
      hashes.length !== batch.length ||
      hashes.some((hash) => !/^[a-f0-9]{40,64}$/.test(hash))
    ) {
      throw new Error("Git returned an unexpected set of file hashes");
    }

    batch.forEach((path, index) => {
      untracked.push({ path, hash: hashes[index] });
    });
  }

  // Catch a HEAD change during collection. This does not make
  // the entire working-tree snapshot atomic.
  const headAfter = removeFinalLineEnding(
    checkedOutput(
      await run(["git", "rev-parse", "--verify", "HEAD"], options),
      "Recheck HEAD",
    ),
  );

  if (headAfter !== head) {
    throw new Error("HEAD changed during snapshot collection; retry");
  }

  return {
    repositoryRoot,
    head,
    untrackedCount: untracked.length,
    untrackedPath: untracked.map((f) => f.path),
    fingerprint: await fingerprint({
      repositoryRoot,
      head,
      trackedDiff,
      untracked,
    }),
  };
}

export async function fingerprint(material: SnapshotMaterial): Promise<string> {
  const normalized = {
    ...material,
    untracked: [...material.untracked].sort((a, b) =>
      a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
    ),
  };

  const bytes = new TextEncoder().encode(JSON.stringify(normalized));

  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);

  const digest = await crypto.subtle.digest("SHA-256", buffer);

  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
