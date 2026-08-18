import { createHash, randomUUID } from "node:crypto";
import { cp, mkdir, readdir, readFile, rename, rm, stat, writeFile, chmod } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bonfireConfigDir } from "./credentials.js";

export const SKILL_NAME = "bonfire-share";
export type SkillTarget = "codex" | "claude";
export type SkillState = "current" | "outdated" | "modified" | "unmanaged" | "missing";

type Installation = {
  target: SkillTarget;
  path: string;
  hash: string;
};

type InstallationManifest = {
  version: 1;
  installations: Installation[];
};

export type SkillEnvironment = {
  bundledSkillDir: string;
  configDir: string;
  targetHomes: Record<SkillTarget, string>;
};

export type SkillResult = {
  target: SkillTarget;
  path: string;
  state: SkillState;
  action: "installed" | "updated" | "unchanged" | "removed" | "absent";
};

export function defaultSkillEnvironment(): SkillEnvironment {
  return {
    bundledSkillDir: fileURLToPath(new URL(`../skills/${SKILL_NAME}`, import.meta.url)),
    configDir: bonfireConfigDir(),
    targetHomes: {
      codex: process.env.CODEX_HOME?.trim() || path.join(homedir(), ".codex"),
      claude: process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(homedir(), ".claude"),
    },
  };
}

export async function detectSkillTargets(environment = defaultSkillEnvironment()): Promise<SkillTarget[]> {
  const detected: SkillTarget[] = [];
  for (const target of ["codex", "claude"] as const) {
    if (await exists(environment.targetHomes[target])) detected.push(target);
  }
  return detected.length > 0 ? detected : ["codex"];
}

export async function installSkill(
  targets: SkillTarget[],
  options: { force?: boolean; environment?: SkillEnvironment } = {},
): Promise<SkillResult[]> {
  const environment = options.environment ?? defaultSkillEnvironment();
  const manifest = await readManifest(environment.configDir);
  const bundledHash = await directoryHash(environment.bundledSkillDir);
  const results: SkillResult[] = [];
  const candidates = await Promise.all(uniqueTargets(targets).map(async (target) => {
    const destination = skillPath(environment, target);
    const installation = manifest.installations.find((item) => item.path === destination);
    const destinationHash = await hashIfPresent(destination);
    const safelyManaged = installation !== undefined && destinationHash === installation.hash;
    if (destinationHash !== null && destinationHash !== bundledHash && !safelyManaged && !options.force) {
      throw new Error(
        `${target} already has a modified or unmanaged ${SKILL_NAME} skill at ${destination}; rerun with --force to replace it`,
      );
    }
    return { target, destination, destinationHash };
  }));

  for (const { target, destination, destinationHash } of candidates) {
    if (destinationHash === bundledHash) {
      upsertInstallation(manifest, { target, path: destination, hash: bundledHash });
      results.push({ target, path: destination, state: "current", action: "unchanged" });
      continue;
    }

    await replaceDirectory(environment.bundledSkillDir, destination);
    upsertInstallation(manifest, { target, path: destination, hash: bundledHash });
    results.push({
      target,
      path: destination,
      state: "current",
      action: destinationHash === null ? "installed" : "updated",
    });
    await writeManifest(environment.configDir, manifest);
  }

  await writeManifest(environment.configDir, manifest);
  return results;
}

export async function skillStatus(
  targets: SkillTarget[],
  environment = defaultSkillEnvironment(),
): Promise<SkillResult[]> {
  const manifest = await readManifest(environment.configDir);
  const bundledHash = await directoryHash(environment.bundledSkillDir);
  const results: SkillResult[] = [];

  for (const target of uniqueTargets(targets)) {
    const destination = skillPath(environment, target);
    const installation = manifest.installations.find((item) => item.path === destination);
    const destinationHash = await hashIfPresent(destination);
    let state: SkillState;
    if (destinationHash === null) state = "missing";
    else if (destinationHash === bundledHash) state = "current";
    else if (!installation) state = "unmanaged";
    else if (destinationHash === installation.hash) state = "outdated";
    else state = "modified";
    results.push({ target, path: destination, state, action: state === "missing" ? "absent" : "unchanged" });
  }
  return results;
}

export async function uninstallSkill(
  targets: SkillTarget[],
  options: { force?: boolean; environment?: SkillEnvironment } = {},
): Promise<SkillResult[]> {
  const environment = options.environment ?? defaultSkillEnvironment();
  const manifest = await readManifest(environment.configDir);
  const results: SkillResult[] = [];

  for (const target of uniqueTargets(targets)) {
    const destination = skillPath(environment, target);
    const installation = manifest.installations.find((item) => item.path === destination);
    const destinationHash = await hashIfPresent(destination);
    if (destinationHash === null) {
      removeInstallation(manifest, destination);
      results.push({ target, path: destination, state: "missing", action: "absent" });
      continue;
    }
    if ((!installation || destinationHash !== installation.hash) && !options.force) {
      throw new Error(
        `${target} ${SKILL_NAME} skill at ${destination} was not installed by this CLI or has been modified; rerun with --force to remove it`,
      );
    }
    await rm(destination, { recursive: true, force: true });
    removeInstallation(manifest, destination);
    results.push({ target, path: destination, state: "missing", action: "removed" });
  }

  await writeManifest(environment.configDir, manifest);
  return results;
}

function skillPath(environment: SkillEnvironment, target: SkillTarget): string {
  return path.join(environment.targetHomes[target], "skills", SKILL_NAME);
}

async function replaceDirectory(source: string, destination: string): Promise<void> {
  const parent = path.dirname(destination);
  await mkdir(parent, { recursive: true });
  const nonce = `${process.pid}-${randomUUID()}`;
  const temporary = path.join(parent, `.${SKILL_NAME}.${nonce}.tmp`);
  const backup = path.join(parent, `.${SKILL_NAME}.${nonce}.backup`);
  await cp(source, temporary, { recursive: true, errorOnExist: true });
  const hadDestination = await exists(destination);
  try {
    if (hadDestination) await rename(destination, backup);
    await rename(temporary, destination);
    if (hadDestination) await rm(backup, { recursive: true, force: true });
  } catch (error) {
    await rm(temporary, { recursive: true, force: true });
    if (hadDestination && await exists(backup) && !await exists(destination)) {
      await rename(backup, destination);
    }
    throw error;
  }
}

async function directoryHash(directory: string): Promise<string> {
  const digest = createHash("sha256");
  const files = await listFiles(directory);
  for (const file of files) {
    digest.update(file);
    digest.update("\0");
    digest.update(await readFile(path.join(directory, file)));
    digest.update("\0");
  }
  return digest.digest("hex");
}

async function listFiles(directory: string, relative = ""): Promise<string[]> {
  const entries = await readdir(path.join(directory, relative), { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    const child = path.join(relative, entry.name);
    if (entry.isDirectory()) files.push(...await listFiles(directory, child));
    else if (entry.isFile()) files.push(child);
    else throw new Error(`bundled skill contains unsupported filesystem entry: ${child}`);
  }
  return files;
}

async function hashIfPresent(directory: string): Promise<string | null> {
  try {
    return await directoryHash(directory);
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

function manifestPath(configDir: string): string {
  return path.join(configDir, "skill-installations.json");
}

async function readManifest(configDir: string): Promise<InstallationManifest> {
  try {
    const parsed = JSON.parse(await readFile(manifestPath(configDir), "utf8")) as Partial<InstallationManifest>;
    if (parsed.version !== 1 || !Array.isArray(parsed.installations)) throw new Error("unsupported format");
    return { version: 1, installations: parsed.installations };
  } catch (error) {
    if (isMissing(error)) return { version: 1, installations: [] };
    throw new Error(`could not read Bonfire skill installation metadata: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function writeManifest(configDir: string, manifest: InstallationManifest): Promise<void> {
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  const target = manifestPath(configDir);
  const temporary = `${target}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  await chmod(temporary, 0o600);
  await rename(temporary, target);
}

function upsertInstallation(manifest: InstallationManifest, installation: Installation): void {
  removeInstallation(manifest, installation.path);
  manifest.installations.push(installation);
}

function removeInstallation(manifest: InstallationManifest, destination: string): void {
  manifest.installations = manifest.installations.filter((item) => item.path !== destination);
}

function uniqueTargets(targets: SkillTarget[]): SkillTarget[] {
  return [...new Set(targets)];
}

async function exists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

function isMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
