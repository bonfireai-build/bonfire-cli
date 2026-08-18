import { constants } from "node:fs";
import { open } from "node:fs/promises";
import type { SelectedFile } from "./selection.js";

export const SNAPSHOT_MAGIC = Buffer.from("BONFIRE-SNAPSHOT/1\n", "utf8");

export async function createSnapshotArchive(
  projectName: string,
  files: SelectedFile[],
): Promise<Buffer> {
  const contents: Buffer[] = [];
  const entries = [];
  for (const file of files) {
    if (file.type === "symlink") {
      entries.push({ path: file.path, type: "symlink" as const, target: file.target! });
      continue;
    }
    let handle;
    try {
      handle = await open(file.absolutePath, constants.O_RDONLY | constants.O_NOFOLLOW);
      const current = await handle.stat();
      if (
        !current.isFile() || current.size !== file.size ||
        current.dev !== file.device || current.ino !== file.inode
      ) {
        throw new Error(`file changed while preparing upload: ${file.path}`);
      }
      const body = await handle.readFile();
      if (body.byteLength !== file.size) {
        throw new Error(`file changed while preparing upload: ${file.path}`);
      }
      entries.push({
        path: file.path,
        type: "file" as const,
        size: body.byteLength,
        ...(file.executable ? { executable: true } : {}),
      });
      contents.push(body);
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("file changed")) throw error;
      throw new Error(`could not safely read ${file.path}: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      await handle?.close();
    }
  }
  const manifest = Buffer.from(JSON.stringify({ version: 1, projectName, entries }), "utf8");
  const length = Buffer.allocUnsafe(4);
  length.writeUInt32BE(manifest.byteLength);
  return Buffer.concat([SNAPSHOT_MAGIC, length, manifest, ...contents]);
}
