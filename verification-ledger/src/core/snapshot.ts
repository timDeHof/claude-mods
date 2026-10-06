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
  scope: string;
  tree: string;
  trackedDiff: string;
  untracked: Array<{ path: string; hash: string }>;
}

export interface GitSnapshot {
  repositoryRoot: string;
  scope: string;
  head: string;
  tree: string;
  // Every file that differs from HEAD, keyed by path, with a hash of its
  // patch (tracked) or of its content (untracked).
  files: Record<string, string>;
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

export async function findRepositoryRoot(
  run: ProcessRunner,
  cwd?: string,
): Promise<string> {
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

  return repositoryRoot;
}

// Where `cwd` sits inside the repository, as Git resolves it: "" at the
// root, otherwise a "/"-separated path with a trailing "/".
export async function findRepositoryPrefix(
  run: ProcessRunner,
  cwd?: string,
): Promise<string> {
  return removeFinalLineEnding(
    checkedOutput(
      await run(["git", "rev-parse", "--show-prefix"], {
        cwd,
        timeoutMs: 30_000,
      }),
      "Find position in repository",
    ),
  );
}

// The snapshot covers `scope` only: Git runs there, paths are relative to
// it, and nothing outside it reaches the fingerprint.
export async function collectGitSnapshot(
  run: ProcessRunner,
  scope?: string,
): Promise<GitSnapshot> {
  const repositoryRoot = await findRepositoryRoot(run, scope);

  scope ??= repositoryRoot;

  const options: ProcessOptions = {
    cwd: scope,
    timeoutMs: 30_000,
  };

  const head = removeFinalLineEnding(
    checkedOutput(
      await run(["git", "rev-parse", "--verify", "HEAD"], options),
      "Read HEAD; the repository needs at least one commit",
    ),
  );

  // The scope's tree stands in for HEAD in the fingerprint, so a commit
  // that leaves the scope untouched does not change it. A directory that
  // HEAD does not contain has no tree.
  const treeResult = await run(
    ["git", "rev-parse", "--verify", "--quiet", "HEAD:./"],
    options,
  );

  const tree =
    treeResult.exitCode === 0 ? removeFinalLineEnding(treeResult.stdout) : "";

  const trackedDiff = checkedOutput(
    await run(
      [
        "git",
        "-c",
        "core.quotePath=false",
        "--no-pager",
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--binary",
        "--no-color",
        "--no-renames",
        "--relative",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        "HEAD",
        "--",
        ".",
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

  const files: GitSnapshot["files"] = {};

  for (const { path, patch } of splitTrackedDiff(trackedDiff)) {
    files[path] = await digest(patch);
  }

  for (const { path, hash } of untracked) {
    files[path] = hash;
  }

  return {
    repositoryRoot,
    scope,
    head,
    tree,
    files,
    untrackedCount: untracked.length,
    untrackedPath: untracked.map((f) => f.path),
    fingerprint: await fingerprint({
      repositoryRoot,
      scope,
      tree,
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

  return digest(JSON.stringify(normalized));
}

// Splits `git diff --no-renames` output into one patch per file. Without
// renames both sides of a header name the same path, so the path is half
// of the header: `a/<path> b/<path>`, or `"a/<path>" "b/<path>"` when Git
// quotes it.
//
// Git ends its own lines with "\n" only. A "\r" or U+2028 comes from file
// content, so it must not start a patch or end a header.
export function splitTrackedDiff(
  diff: string,
): Array<{ path: string; patch: string }> {
  const marker = "diff --git ";

  return diff
    .split(/(?<=\n)(?=diff --git )/)
    .filter((patch) => patch.startsWith(marker))
    .map((patch) => {
      const end = patch.indexOf("\n");
      const header = patch.slice(marker.length, end < 0 ? undefined : end);
      const [start, wrapping] = header.startsWith('"') ? [3, 9] : [2, 5];

      return {
        path: header.slice(start, start + (header.length - wrapping) / 2),
        patch,
      };
    });
}

async function digest(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);

  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);

  const digest = await crypto.subtle.digest("SHA-256", buffer);

  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
