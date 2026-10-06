import { describe, expect, it } from "vitest";

import {
  collectGitSnapshot,
  type ProcessResult,
  type ProcessRunner,
} from "../src/core/snapshot.ts";

function success(stdout: string): ProcessResult {
  return {
    stdout,
    stderr: "",
    exitCode: 0,
    isStdoutTruncated: false,
    isStderrTruncated: false,
  };
}

function fixture() {
  const state = {
    diff: "",
    head: "a".repeat(40),
    tree: "e".repeat(40),
    paths: [] as string[],
    hashes: new Map<string, string>(),
    truncateDiff: false,
    failHead: false,
    changeHead: false,
  };

  let headReads = 0;
  const directories: Array<string | undefined> = [];

  const run: ProcessRunner = async (argv, options) => {
    if (argv.includes("--show-toplevel")) {
      return success("/fixture/project\n");
    }

    directories.push(options?.cwd);

    if (argv.includes("HEAD:./")) {
      return success(`${state.tree}\n`);
    }

    if (argv.includes("rev-parse")) {
      if (state.failHead) {
        return {
          ...success(""),
          exitCode: 128,
          stderr: "HEAD does not exist",
        };
      }

      headReads += 1;

      return success(
        `${
          state.changeHead && headReads > 1 ? "b".repeat(40) : state.head
        }\n`,
      );
    }

    if (argv.includes("diff")) {
      return {
        ...success(state.diff),
        isStdoutTruncated: state.truncateDiff,
      };
    }

    if (argv.includes("ls-files")) {
      return success(state.paths.length ? `${state.paths.join("\0")}\0` : "");
    }

    if (argv.includes("hash-object")) {
      const paths = argv.slice(argv.indexOf("--") + 1);

      return success(
        `${paths.map((path) => state.hashes.get(path)).join("\n")}\n`,
      );
    }

    throw new Error(`Unexpected command: ${argv.join(" ")}`);
  };

  return { state, run, directories };
}

describe("Git snapshot collection", () => {
  it("collects a clean repository snapshot", async () => {
    const { run } = fixture();
    const snapshot = await collectGitSnapshot(run);

    expect(snapshot.repositoryRoot).toBe("/fixture/project");
    expect(snapshot.head).toBe("a".repeat(40));
    expect(snapshot.untrackedCount).toBe(0);
    expect(snapshot.fingerprint).toMatch(/^[a-f0-9]{64}$/);
  });

  it("changes the fingerprint when tracked diff content changes", async () => {
    const { state, run } = fixture();
    const before = await collectGitSnapshot(run);

    state.diff = "source edit or deletion patch";

    const after = await collectGitSnapshot(run);

    expect(after.fingerprint).not.toBe(before.fingerprint);
  });

  it("includes untracked files and their contents", async () => {
    const { state, run } = fixture();

    state.paths = ["src/new.ts"];
    state.hashes.set("src/new.ts", "c".repeat(40));

    const before = await collectGitSnapshot(run);

    state.hashes.set("src/new.ts", "d".repeat(40));

    const after = await collectGitSnapshot(run);

    expect(before.untrackedCount).toBe(1);
    expect(after.fingerprint).not.toBe(before.fingerprint);
  });

  it("identifies each changed file by its content", async () => {
    const { state, run } = fixture();
    const a = "diff --git a/a.ts b/a.ts\n+1\n";

    state.diff = `${a}diff --git a/b.ts b/b.ts\n+1\n`;
    state.paths = ["new.ts"];
    state.hashes.set("new.ts", "c".repeat(40));

    const before = await collectGitSnapshot(run);

    state.diff = `${a}diff --git a/b.ts b/b.ts\n+2\n`;

    const after = await collectGitSnapshot(run);

    expect(Object.keys(before.files).sort()).toEqual(["a.ts", "b.ts", "new.ts"]);
    expect(before.tree).toBe("e".repeat(40));
    expect(before.files["new.ts"]).toBe("c".repeat(40));
    expect(after.files["a.ts"]).toBe(before.files["a.ts"]);
    expect(after.files["b.ts"]).not.toBe(before.files["b.ts"]);
  });

  it("runs every Git command in the scope directory", async () => {
    const { run, directories } = fixture();
    const snapshot = await collectGitSnapshot(run, "/fixture/project/app");

    expect(snapshot.scope).toBe("/fixture/project/app");
    expect(new Set(directories)).toEqual(new Set(["/fixture/project/app"]));
  });

  it("scopes to the repository root when no directory is given", async () => {
    const { run } = fixture();

    expect((await collectGitSnapshot(run)).scope).toBe("/fixture/project");
  });

  it("keeps the fingerprint when HEAD moves but the scope tree does not", async () => {
    const { state, run } = fixture();
    const before = await collectGitSnapshot(run);

    state.head = "b".repeat(40);

    const after = await collectGitSnapshot(run);

    expect(after.head).toBe("b".repeat(40));
    expect(after.fingerprint).toBe(before.fingerprint);
  });

  it("changes the fingerprint when the scope tree changes", async () => {
    const { state, run } = fixture();
    const before = await collectGitSnapshot(run);

    state.tree = "f".repeat(40);

    const after = await collectGitSnapshot(run);

    expect(after.fingerprint).not.toBe(before.fingerprint);
  });

  it("rejects truncated diff output", async () => {
    const { state, run } = fixture();
    state.truncateDiff = true;

    await expect(collectGitSnapshot(run)).rejects.toThrow("truncated output");
  });

  it("rejects repositories without HEAD", async () => {
    const { state, run } = fixture();
    state.failHead = true;

    await expect(collectGitSnapshot(run)).rejects.toThrow(
      "at least one commit",
    );
  });

  it("rejects HEAD changes during collection", async () => {
    const { state, run } = fixture();
    state.changeHead = true;

    await expect(collectGitSnapshot(run)).rejects.toThrow("HEAD changed");
  });
});
