import { execFile, spawn } from "node:child_process";
import { lstat, mkdtemp, readdir, readlink, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type SelectedFile = {
  path: string;
  absolutePath: string;
  type: "file" | "symlink";
  size: number;
  executable: boolean;
  device?: number;
  inode?: number;
  target?: string;
};

export type Selection = {
  root: string;
  files: SelectedFile[];
  byteSize: number;
  ignoredCount: number;
  includedOverrides: string[];
  explicitExcludes: string[];
};

export async function selectProjectFiles(input: {
  root: string;
  includes?: string[];
  excludes?: string[];
}): Promise<Selection> {
  const root = await realpath(input.root);
  const metadata = await lstat(root);
  if (!metadata.isDirectory()) throw new Error("project root must be a directory");
  const includes = input.includes?.map((value) => normalizeSelectionPath(root, value)) ?? [];
  const excludes = input.excludes?.map((value) => normalizeSelectionPath(root, value)) ?? [];
  const includeSet = new Set(includes);
  for (const excluded of excludes) {
    if (includeSet.has(excluded)) {
      throw new Error(`path is both included and excluded: ${displayPath(excluded)}`);
    }
  }
  if (includes.some(isGitPath)) throw new Error(".git can never be included");

  const basePaths = await gitVisiblePaths(root);
  for (const candidate of basePaths) validatePortablePath(candidate);
  const selectedPaths = new Set(basePaths.filter((candidate) => !isGitPath(candidate)));
  const restoredPaths = new Set<string>();
  for (const included of includes) {
    for (const candidate of await walkIncludedPath(root, included)) {
      validatePortablePath(candidate);
      if (isGitPath(candidate)) continue;
      if (!selectedPaths.has(candidate)) restoredPaths.add(candidate);
      selectedPaths.add(candidate);
    }
  }
  for (const candidate of [...selectedPaths]) {
    if (excludes.some((excluded) => pathMatches(candidate, excluded))) {
      selectedPaths.delete(candidate);
      restoredPaths.delete(candidate);
    }
  }

  const files: SelectedFile[] = [];
  for (const relativePath of [...selectedPaths].sort()) {
    const absolutePath = path.join(root, ...relativePath.split("/"));
    let stats;
    try {
      stats = await lstat(absolutePath);
    } catch (error) {
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      if (code === "ENOENT") throw new Error(`file changed during selection: ${relativePath}`);
      throw error;
    }
    if (stats.isFile()) {
      files.push({
        path: relativePath,
        absolutePath,
        type: "file",
        size: stats.size,
        executable: (stats.mode & 0o111) !== 0,
        device: stats.dev,
        inode: stats.ino,
      });
    } else if (stats.isSymbolicLink()) {
      const target = await readlink(absolutePath);
      validateSymlink(root, relativePath, target);
      files.push({
        path: relativePath,
        absolutePath,
        type: "symlink",
        size: 0,
        executable: false,
        target,
      });
    }
  }

  return {
    root,
    files,
    byteSize: files.reduce((total, file) => total + file.size, 0),
    ignoredCount: 0,
    includedOverrides: includes.filter((included) =>
      [...restoredPaths].some((candidate) => pathMatches(candidate, included))
    ),
    explicitExcludes: excludes,
  };
}

async function gitVisiblePaths(root: string): Promise<string[]> {
  const temporary = await mkdtemp(path.join(tmpdir(), "bonfire-gitignore-"));
  const gitDir = path.join(temporary, "repo.git");
  try {
    try {
      await execFileAsync("git", ["init", "--bare", "--quiet", gitDir]);
    } catch (error) {
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      if (code === "ENOENT") {
        throw new Error("git is required to apply .gitignore rules");
      }
      throw error;
    }
    const output = await collectGitOutput([
      `--git-dir=${gitDir}`,
      `--work-tree=${root}`,
      "-c",
      "core.excludesFile=/dev/null",
      "ls-files",
      "--others",
      "--exclude-standard",
      "-z",
      "--",
      ".",
    ]);
    return output
      .split("\0")
      .filter(Boolean)
      .map((value) => value.replace(/^\.\//, ""));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

function collectGitOutput(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, { stdio: ["ignore", "pipe", "pipe"] });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolve(Buffer.concat(stdout).toString("utf8"));
      else reject(new Error(Buffer.concat(stderr).toString("utf8").trim() || "git file selection failed"));
    });
  });
}

async function walkIncludedPath(root: string, relativePath: string): Promise<string[]> {
  const target = relativePath ? path.join(root, ...relativePath.split("/")) : root;
  let stats;
  try {
    stats = await lstat(target);
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (code === "ENOENT") throw new Error(`included path does not exist: ${displayPath(relativePath)}`);
    throw error;
  }
  if (stats.isFile() || stats.isSymbolicLink()) return relativePath ? [relativePath] : [];
  if (!stats.isDirectory()) return [];
  const results: string[] = [];
  for (const entry of await readdir(target, { withFileTypes: true })) {
    const child = relativePath ? `${relativePath}/${entry.name}` : entry.name;
    if (isGitPath(child)) continue;
    if (entry.isDirectory()) results.push(...await walkIncludedPath(root, child));
    else if (entry.isFile() || entry.isSymbolicLink()) results.push(child);
  }
  return results;
}

function normalizeSelectionPath(root: string, value: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new Error("include/exclude path cannot be empty");
  const absolute = path.resolve(root, trimmed);
  if (absolute !== root && !absolute.startsWith(`${root}${path.sep}`)) {
    throw new Error(`selection path leaves the project root: ${value}`);
  }
  return path.relative(root, absolute).split(path.sep).join("/").replace(/\/$/, "");
}

function pathMatches(candidate: string, selected: string): boolean {
  return selected === "" || candidate === selected || candidate.startsWith(`${selected}/`);
}

function isGitPath(candidate: string): boolean {
  return candidate.split("/").includes(".git");
}

function validateSymlink(root: string, relativePath: string, target: string): void {
  if (path.isAbsolute(target)) throw new Error(`absolute symlink is not shareable: ${relativePath}`);
  const resolved = path.resolve(root, path.dirname(relativePath), target);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
    throw new Error(`symlink leaves the project root: ${relativePath}`);
  }
}

function validatePortablePath(value: string): void {
  if (
    !value || value.includes("\\") || value.startsWith("/") ||
    value.split("/").some((segment) => !segment || segment === "." || segment === "..")
  ) {
    throw new Error(`path cannot be represented safely in a Bonfire snapshot: ${value}`);
  }
}

function displayPath(value: string): string {
  return value || ".";
}
