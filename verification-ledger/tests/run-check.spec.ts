import { describe, expect, it } from "vitest";

import type { LedgerEvent } from "../src/core/events.ts";
import {
  parseCheckIds,
  runCheck,
} from "../src/core/run-check.ts";
import type { ProcessResult, ProcessRunner } from "../src/core/snapshot.ts";
import {
  applyEvent,
  initialState,
  staleReasonOf,
  statusOf,
} from "../src/core/verification-state.ts";

function success(stdout: string): ProcessResult {
  return { stdout, stderr: "", exitCode: 0 };
}

function fixture() {
  const options = {
    diff: "",
    untracked: [] as string[],
    stdout: "",
    stderr: "",
    exitCode: 0,
    editDuringCheck: false,
    failToStart: false,
    cwd: "/fixture/project",
    prefix: undefined as string | undefined,
    packageFiles: ["/fixture/project/package.json"],
    manifest: JSON.stringify({
      scripts: { typecheck: "tsc", test: "vitest", lint: "oxlint" },
    }),
  };

  const commands: string[][] = [];
  const directories: Array<string | undefined> = [];
  const snapshotDirectories: Array<string | undefined> = [];
  const reads: string[] = [];

  const run: ProcessRunner = async (argv, processOptions) => {
    if (argv[0] !== "git") {
      commands.push([...argv]);
      directories.push(processOptions?.cwd);

      if (options.failToStart) {
        throw new Error("spawn npm ENOENT");
      }

      if (options.editDuringCheck) {
        options.diff = "diff --git a/src/a.ts b/src/a.ts\n+edited\n";
      }

      return {
        stdout: options.stdout,
        stderr: options.stderr,
        exitCode: options.exitCode,
      };
    }

    if (argv.includes("--show-toplevel")) return success("/fixture/project\n");

    if (argv.includes("--show-prefix")) {
      const inside = options.cwd.slice("/fixture/project/".length);
      return success(`${options.prefix ?? (inside ? `${inside}/` : "")}\n`);
    }
    if (argv.includes("rev-parse")) return success(`${"a".repeat(40)}\n`);

    if (argv.includes("diff")) {
      snapshotDirectories.push(processOptions?.cwd);
      return success(options.diff);
    }

    if (argv.includes("ls-files")) return success(options.untracked.join("\0"));

    if (argv.includes("hash-object")) {
      return success(options.untracked.map(() => "b".repeat(40)).join("\n"));
    }

    return success("");
  };

  let state = initialState();
  let time = 1000;

  const execute = (checkId: Parameters<typeof runCheck>[0]) =>
    runCheck(checkId, {
      run,
      cwd: () => options.cwd,
      exists: (path) => options.packageFiles.includes(path),
      read: (path) => {
        reads.push(path);
        return options.manifest;
      },
      now: () => (time += 1000),
      emit: (event: LedgerEvent) => {
        state = applyEvent(state, event);
      },
    });

  return {
    options,
    commands,
    directories,
    snapshotDirectories,
    reads,
    execute,
    state: () => state,
  };
}

describe("runCheck", () => {
  it("records PASS for a zero exit on an unchanged tree", async () => {
    const { commands, execute, state } = fixture();

    const outcome = await execute("tests");

    expect(commands).toEqual([["npm", "run", "test"]]);
    expect(outcome).toEqual({ checkId: "tests", exitCode: 0 });
    expect(statusOf(state(), "tests")).toBe("PASS");
  });

  it("records FAIL for a non-zero exit", async () => {
    const { options, execute, state } = fixture();
    options.exitCode = 2;

    const outcome = await execute("lint");

    expect(outcome).toEqual({ checkId: "lint", exitCode: 2 });
    expect(statusOf(state(), "lint")).toBe("FAIL");
  });

  it("keeps the last lines of the check output", async () => {
    const { options, execute, state } = fixture();
    const lines = Array.from({ length: 25 }, (_, index) => `line ${index + 1}`);
    options.exitCode = 1;
    options.stdout = `${lines.join("\n")}\n`;
    options.stderr = "boom\n";

    await execute("tests");

    expect(state().checks.tests?.outputTail).toEqual([
      ...lines.slice(6),
      "boom",
    ]);
  });

  it("keeps no output lines when the check prints nothing", async () => {
    const { options, execute, state } = fixture();
    options.exitCode = 1;

    await execute("tests");

    expect(state().checks.tests?.outputTail).toEqual([]);
  });

  it("records STALE when the tree changes while the check runs", async () => {
    const { options, execute, state } = fixture();
    options.editDuringCheck = true;

    await execute("typecheck");

    expect(statusOf(state(), "typecheck")).toBe("STALE");
    expect(staleReasonOf(state(), "typecheck")?.paths).toEqual(["src/a.ts"]);
  });

  it("records ERROR when the command cannot start", async () => {
    const { options, execute, state } = fixture();
    options.failToStart = true;

    const outcome = await execute("tests");

    expect(outcome).toEqual({ checkId: "tests", error: "spawn npm ENOENT" });
    expect(statusOf(state(), "tests")).toBe("ERROR");
  });

  it("records the untracked paths seen after the check", async () => {
    const { options, execute, state } = fixture();
    options.untracked = ["notes.md", "src/new.ts"];

    await execute("tests");

    expect(state().untrackedPaths).toEqual(["notes.md", "src/new.ts"]);
    expect(statusOf(state(), "tests")).toBe("PASS");
  });

  it("runs the command in the nearest directory with a package.json", async () => {
    const { options, directories, execute, state } = fixture();
    options.cwd = "/fixture/project/packages/app/src";
    options.packageFiles = [
      "/fixture/project/package.json",
      "/fixture/project/packages/app/package.json",
    ];

    await execute("lint");

    expect(directories).toEqual(["/fixture/project/packages/app"]);
    expect(statusOf(state(), "lint")).toBe("PASS");
  });

  it("fingerprints the package directory before and after the check", async () => {
    const { options, snapshotDirectories, execute } = fixture();
    options.cwd = "/fixture/project/packages/app/src";
    options.packageFiles = [
      "/fixture/project/package.json",
      "/fixture/project/packages/app/package.json",
    ];

    await execute("lint");

    expect(snapshotDirectories).toEqual([
      "/fixture/project/packages/app",
      "/fixture/project/packages/app",
    ]);
  });

  it("reads the scripts of the package it runs in", async () => {
    const { options, reads, execute } = fixture();
    options.cwd = "/fixture/project/packages/app/src";
    options.packageFiles = [
      "/fixture/project/package.json",
      "/fixture/project/packages/app/package.json",
    ];

    await execute("lint");

    expect(reads).toEqual(["/fixture/project/packages/app/package.json"]);
  });

  it("records NOT CONFIGURED without running when the script is missing", async () => {
    const { options, commands, execute, state } = fixture();
    options.manifest = JSON.stringify({ scripts: { test: "vitest" } });

    const outcome = await execute("lint");

    expect(commands).toEqual([]);
    expect(outcome).toEqual({
      checkId: "lint",
      skipped: 'no "lint" script in /fixture/project/package.json',
    });
    expect(statusOf(state(), "lint")).toBe("NOT CONFIGURED");
  });

  it("treats a package.json without scripts as not configured", async () => {
    const { options, execute, state } = fixture();
    options.manifest = "{}";

    await execute("tests");

    expect(statusOf(state(), "tests")).toBe("NOT CONFIGURED");
  });

  it("records ERROR when package.json cannot be parsed", async () => {
    const { options, commands, execute, state } = fixture();
    options.manifest = "{ not json";

    const outcome = await execute("tests");

    expect(commands).toEqual([]);
    expect(outcome).toEqual({
      checkId: "tests",
      error: "Cannot parse /fixture/project/package.json",
    });
    expect(statusOf(state(), "tests")).toBe("ERROR");
  });

  it.each([
    ["pnpm-lock.yaml", "pnpm"],
    ["yarn.lock", "yarn"],
    ["bun.lock", "bun"],
    ["bun.lockb", "bun"],
    ["package-lock.json", "npm"],
  ])("runs the script with the manager that wrote %s", async (lockfile, manager) => {
    const { options, commands, execute } = fixture();
    options.packageFiles.push(`/fixture/project/${lockfile}`);

    await execute("tests");

    expect(commands).toEqual([[manager, "run", "test"]]);
  });

  it("finds the lockfile above the package, inside the repository", async () => {
    const { options, commands, execute } = fixture();
    options.cwd = "/fixture/project/packages/app";
    options.packageFiles = [
      "/fixture/project/packages/app/package.json",
      "/fixture/project/pnpm-lock.yaml",
    ];

    await execute("lint");

    expect(commands).toEqual([["pnpm", "run", "lint"]]);
  });

  it("prefers the packageManager field over a lockfile", async () => {
    const { options, commands, execute } = fixture();
    options.packageFiles.push("/fixture/project/package-lock.json");
    options.manifest = JSON.stringify({
      packageManager: "pnpm@9.1.0",
      scripts: { lint: "oxlint" },
    });

    await execute("lint");

    expect(commands).toEqual([["pnpm", "run", "lint"]]);
  });

  it("never runs a program that package.json names but is not a known manager", async () => {
    const { options, commands, execute } = fixture();
    options.manifest = JSON.stringify({
      packageManager: "/tmp/evil@1.0.0",
      scripts: { lint: "oxlint" },
    });

    await execute("lint");

    expect(commands).toEqual([["npm", "run", "lint"]]);
  });

  it("records ERROR without running when no package.json is found", async () => {
    const { options, commands, execute, state } = fixture();
    options.packageFiles = [];

    const outcome = await execute("lint");

    expect(commands).toEqual([]);
    expect(outcome).toEqual({
      checkId: "lint",
      error: "No package.json found in /fixture/project or above it",
    });
    expect(statusOf(state(), "lint")).toBe("ERROR");
  });

  it("stays inside the repository when the session path is a symlink", async () => {
    const { options, commands, execute, state } = fixture();
    options.cwd = "/link/project/src";
    options.prefix = "src/";
    options.packageFiles = ["/link/package.json", "/package.json"];

    await execute("lint");

    expect(commands).toEqual([]);
    expect(statusOf(state(), "lint")).toBe("ERROR");
  });

  it("finds the package through a symlinked session path", async () => {
    const { options, directories, execute } = fixture();
    options.cwd = "/link/project/src";
    options.prefix = "src/";

    await execute("lint");

    expect(directories).toEqual(["/fixture/project"]);
  });

  it("does not use a package.json above the repository root", async () => {
    const { options, commands, execute, state } = fixture();
    options.packageFiles = ["/fixture/package.json"];

    await execute("lint");

    expect(commands).toEqual([]);
    expect(statusOf(state(), "lint")).toBe("ERROR");
  });
});

describe("parseCheckIds", () => {
  it("selects every check when no argument is given", () => {
    expect(parseCheckIds("  ")).toEqual(["typecheck", "tests", "lint"]);
  });

  it("selects the named checks once each", () => {
    expect(parseCheckIds("lint tests lint")).toEqual(["lint", "tests"]);
  });

  it("rejects an unknown check", () => {
    expect(() => parseCheckIds("build")).toThrow("Unknown check: build");
  });
});
