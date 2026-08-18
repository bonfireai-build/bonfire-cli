import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { selectProjectFiles } from "./selection.js";

test("applies nested gitignores, restores includes, excludes paths, and omits .git", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "bonfire-selection-test-"));
  try {
    await mkdir(path.join(root, "src", "generated"), { recursive: true });
    await mkdir(path.join(root, ".agents", "skills"), { recursive: true });
    await mkdir(path.join(root, ".git"), { recursive: true });
    await writeFile(path.join(root, ".gitignore"), ".agents/\n.env*\ndist/\n");
    await writeFile(path.join(root, "src", ".gitignore"), "generated/*\n!generated/keep.ts\n");
    await writeFile(path.join(root, "src", "index.ts"), "export {};\n");
    await writeFile(path.join(root, "src", "generated", "drop.ts"), "drop\n");
    await writeFile(path.join(root, "src", "generated", "keep.ts"), "keep\n");
    await writeFile(path.join(root, ".agents", "skills", "share.md"), "skill\n");
    await writeFile(path.join(root, ".env.local"), "SECRET=x\n");
    await writeFile(path.join(root, ".git", "config"), "secret\n");

    const selection = await selectProjectFiles({
      root,
      includes: [".agents/skills"],
      excludes: ["src/index.ts"],
    });
    assert.deepEqual(selection.files.map((file) => file.path), [
      ".agents/skills/share.md",
      ".gitignore",
      "src/.gitignore",
      "src/generated/keep.ts",
    ]);
    assert.deepEqual(selection.includedOverrides, [".agents/skills"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects conflicting selection and unsafe symlinks", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "bonfire-selection-test-"));
  try {
    await writeFile(path.join(root, "file.txt"), "hello");
    await assert.rejects(
      selectProjectFiles({ root, includes: ["file.txt"], excludes: ["file.txt"] }),
      /both included and excluded/,
    );
    await symlink("../outside", path.join(root, "escape"));
    await assert.rejects(selectProjectFiles({ root }), /symlink leaves/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("preserves internal relative symlinks", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "bonfire-selection-test-"));
  try {
    await mkdir(path.join(root, "src"));
    await writeFile(path.join(root, "src", "target.txt"), "hello");
    await symlink("src/target.txt", path.join(root, "current.txt"));
    const selection = await selectProjectFiles({ root });
    const link = selection.files.find((file) => file.path === "current.txt");
    assert.equal(link?.type, "symlink");
    assert.equal(link?.target, "src/target.txt");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
