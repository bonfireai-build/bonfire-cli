import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createSnapshotArchive } from "./archive.js";
import { selectProjectFiles } from "./selection.js";

test("refuses to follow a file replaced by a symlink after selection", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "bonfire-archive-test-"));
  const outside = path.join(root, "..", `${path.basename(root)}-secret`);
  try {
    await writeFile(path.join(root, "safe.txt"), "safe");
    await writeFile(outside, "secret");
    const selection = await selectProjectFiles({ root });
    await rm(path.join(root, "safe.txt"));
    await symlink(outside, path.join(root, "safe.txt"));
    await assert.rejects(
      createSnapshotArchive("Example", selection.files),
      /could not safely read|file changed/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { force: true });
  }
});
