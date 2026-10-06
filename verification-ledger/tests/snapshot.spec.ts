import { describe, expect, it } from "vitest";

import { fingerprint, type SnapshotMaterial } from "../src/core/snapshot.ts";

function fixture(): SnapshotMaterial {
  return {
    repositoryRoot: "/fixture/project",
    scope: "/fixture/project",
    tree: "a".repeat(40),
    trackedDiff: "",
    untracked: [],
  };
}

describe("snapshot fingerprint", () => {
  it("returns a deterministic SHA-256 hex string", async () => {
    const material = fixture();

    const first = await fingerprint(material);
    const second = await fingerprint(material);

    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(second).toBe(first);
  });

  it("changes when the tracked diff changes", async () => {
    const original = fixture();
    const changed = {
      ...original,
      trackedDiff: "changed source content",
    };

    expect(await fingerprint(changed)).not.toBe(await fingerprint(original));
  });

  it("changes when the scope tree changes", async () => {
    const original = fixture();
    const changed = { ...original, tree: "b".repeat(40) };

    expect(await fingerprint(changed)).not.toBe(await fingerprint(original));
  });

  it("normalizes untracked file order without mutating input", async () => {
    const material: SnapshotMaterial = {
      ...fixture(),
      untracked: [
        { path: "z.ts", hash: "b".repeat(40) },
        { path: "a.ts", hash: "c".repeat(40) },
      ],
    };

    const reordered: SnapshotMaterial = {
      ...material,
      untracked: [...material.untracked].reverse(),
    };

    expect(await fingerprint(material)).toBe(await fingerprint(reordered));

    expect(material.untracked.map(({ path }) => path)).toEqual([
      "z.ts",
      "a.ts",
    ]);
  });

  it("changes when an untracked file hash changes", async () => {
    const original: SnapshotMaterial = {
      ...fixture(),
      untracked: [{ path: "new.ts", hash: "b".repeat(40) }],
    };

    const changed: SnapshotMaterial = {
      ...original,
      untracked: [{ path: "new.ts", hash: "c".repeat(40) }],
    };

    expect(await fingerprint(changed)).not.toBe(await fingerprint(original));
  });
});
