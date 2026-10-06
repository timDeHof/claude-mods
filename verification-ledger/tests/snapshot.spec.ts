import { describe, expect, it } from "vitest";

import {
  fingerprint,
  splitTrackedDiff,
  type SnapshotMaterial,
} from "../src/core/snapshot.ts";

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

describe("splitTrackedDiff", () => {
  it("returns one patch per file", () => {
    const first = "diff --git a/src/a.ts b/src/a.ts\n@@ -1 +1 @@\n-1\n+2\n";
    const second = "diff --git a/b.ts b/b.ts\ndeleted file mode 100644\n";

    expect(splitTrackedDiff(first + second)).toEqual([
      { path: "src/a.ts", patch: first },
      { path: "b.ts", patch: second },
    ]);
  });

  it("reads a path that contains spaces and b/", () => {
    const patch = "diff --git a/my b/file.ts b/my b/file.ts\n";

    expect(splitTrackedDiff(patch)[0]?.path).toBe("my b/file.ts");
  });

  it("reads a quoted path", () => {
    const patch = 'diff --git "a/tab\\there.ts" "b/tab\\there.ts"\n';

    expect(splitTrackedDiff(patch)[0]?.path).toBe("tab\\there.ts");
  });

  it("does not start a patch at a line break inside file content", () => {
    const patch =
      "diff --git a/real.ts b/real.ts\n" +
      "+one\rdiff --git a/fake.ts b/fake.ts\n" +
      "+two\u2028diff --git a/fake.ts b/fake.ts\n" +
      "+three\u2029diff --git a/fake.ts b/fake.ts\n";

    expect(splitTrackedDiff(patch)).toEqual([{ path: "real.ts", patch }]);
  });

  it("returns nothing for an empty diff", () => {
    expect(splitTrackedDiff("")).toEqual([]);
  });
});
