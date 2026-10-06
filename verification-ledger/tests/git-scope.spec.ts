import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { collectGitSnapshot, type ProcessRunner } from "../src/core/snapshot.ts";

const run: ProcessRunner = (argv, options) =>
  new Promise((resolve) => {
    execFile(
      argv[0],
      argv.slice(1),
      { cwd: options?.cwd, encoding: "utf8" },
      (error, stdout, stderr) => {
        resolve({
          stdout,
          stderr,
          exitCode: error ? (typeof error.code === "number" ? error.code : 1) : 0,
        });
      },
    );
  });

describe("Git snapshot scope in a real repository", () => {
  let root: string;
  let app: string;

  async function git(...argv: string[]) {
    const result = await run(
      [
        "git",
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.com",
        "-c",
        "commit.gpgsign=false",
        ...argv,
      ],
      { cwd: root },
    );

    expect(result.stderr + result.stdout).toSatisfy(() => result.exitCode === 0);
  }

  beforeEach(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "ledger-scope-")));
    app = join(root, "app");

    mkdirSync(app);
    mkdirSync(join(root, "sibling"));
    writeFileSync(join(app, "index.ts"), "export const app = 1;\n");
    writeFileSync(join(root, "sibling", "index.ts"), "export const sibling = 1;\n");

    await git("init", "--quiet");
    await git("add", ".");
    await git("commit", "--quiet", "-m", "Initial");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("ignores edits, new files, and commits outside the scope", async () => {
    const before = await collectGitSnapshot(run, app);

    writeFileSync(join(root, "sibling", "index.ts"), "export const sibling = 2;\n");
    writeFileSync(join(root, "sibling", "new.ts"), "export {};\n");

    const edited = await collectGitSnapshot(run, app);

    await git("add", ".");
    await git("commit", "--quiet", "-m", "Change sibling");

    const committed = await collectGitSnapshot(run, app);

    expect(edited.untrackedPath).toEqual([]);
    expect(edited.fingerprint).toBe(before.fingerprint);
    expect(committed.head).not.toBe(before.head);
    expect(committed.fingerprint).toBe(before.fingerprint);
  });

  it("changes with a tracked edit inside the scope", async () => {
    const before = await collectGitSnapshot(run, app);

    writeFileSync(join(app, "index.ts"), "export const app = 2;\n");

    const after = await collectGitSnapshot(run, app);

    expect(after.fingerprint).not.toBe(before.fingerprint);
  });

  it("names edited, deleted, and oddly named files", async () => {
    writeFileSync(join(app, "my file é.ts"), "export {};\n");
    writeFileSync(join(app, "gone.ts"), "export {};\n");
    await git("add", ".");
    await git("commit", "--quiet", "-m", "Add files");

    const before = await collectGitSnapshot(run, app);

    writeFileSync(join(app, "index.ts"), "export const app = 2;\n");
    writeFileSync(join(app, "my file é.ts"), "export const changed = 1;\n");
    rmSync(join(app, "gone.ts"));

    const after = await collectGitSnapshot(run, app);

    expect(before.files).toEqual({});
    expect(Object.keys(after.files).sort()).toEqual([
      "gone.ts",
      "index.ts",
      "my file é.ts",
    ]);
  });

  it("lists untracked files inside the scope relative to it", async () => {
    const before = await collectGitSnapshot(run, app);

    writeFileSync(join(app, "new.ts"), "export {};\n");

    const after = await collectGitSnapshot(run, app);

    expect(after.untrackedPath).toEqual(["new.ts"]);
    expect(after.fingerprint).not.toBe(before.fingerprint);
  });

  it("changes when an edit inside the scope is committed", async () => {
    const before = await collectGitSnapshot(run, app);

    writeFileSync(join(app, "index.ts"), "export const app = 2;\n");
    await git("add", ".");
    await git("commit", "--quiet", "-m", "Change app");

    const after = await collectGitSnapshot(run, app);

    expect(after.fingerprint).not.toBe(before.fingerprint);
  });

  it("snapshots a directory that HEAD does not contain", async () => {
    const fresh = join(root, "fresh");
    mkdirSync(fresh);
    writeFileSync(join(fresh, "index.ts"), "export {};\n");

    const snapshot = await collectGitSnapshot(run, fresh);

    expect(snapshot.untrackedPath).toEqual(["index.ts"]);
  });
});
