#!/usr/bin/env node
import path from "node:path";
import {
  assertCredentialPolicy,
  type ApiTarget,
  DEFAULT_API_URL,
  resolveApiTarget,
  validateProjectUrl,
} from "./api-target.js";
import { createSnapshotArchive } from "./archive.js";
import { readCredential, removeCredential } from "./credentials.js";
import { loginToBonfire } from "./device-auth.js";
import { selectProjectFiles } from "./selection.js";
import {
  detectSkillTargets,
  installSkill,
  skillStatus,
  uninstallSkill,
  type SkillResult,
  type SkillTarget,
} from "./skill-installer.js";

const MAX_SNAPSHOT_BYTES = 100 * 1024 * 1024;

type ShareOptions = {
  root: string;
  target: ApiTarget;
  name?: string;
  includes: string[];
  excludes: string[];
  yes: boolean;
  dryRun: boolean;
  json: boolean;
};

type SkillOptions = {
  target?: SkillTarget | "all";
  force: boolean;
};

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (command === "share") return share(parseShareOptions(args));
  if (command === "login") {
    const target = parseLoginOptions(args);
    const result = await loginToBonfire(target);
    process.stdout.write(
      result === "already-logged-in"
        ? `Already logged in to ${target.apiUrl}.\n`
        : `Logged in to ${target.apiUrl}.\n`,
    );
    return;
  }
  if (command === "install-skill") return manageSkill("install", parseSkillOptions(args));
  if (command === "skill-status") return manageSkill("status", parseSkillOptions(args));
  if (command === "uninstall-skill") return manageSkill("uninstall", parseSkillOptions(args));
  if (command === "logout") {
    await removeCredential();
    process.stdout.write("Removed the local Bonfire CLI credential.\n");
    return;
  }
  if (command === "help" || command === "--help" || command === "-h" || command === undefined) {
    process.stdout.write(helpText());
    return;
  }
  throw new Error(`unknown command: ${command}\n\n${helpText()}`);
}

async function manageSkill(
  operation: "install" | "status" | "uninstall",
  options: SkillOptions,
): Promise<void> {
  const targets = options.target === "all"
    ? ["codex", "claude"] satisfies SkillTarget[]
    : options.target
      ? [options.target]
      : await detectSkillTargets();
  const results = operation === "install"
    ? await installSkill(targets, { force: options.force })
    : operation === "uninstall"
      ? await uninstallSkill(targets, { force: options.force })
      : await skillStatus(targets);
  process.stdout.write(formatSkillResults(operation, results));
}

async function share(options: ShareOptions): Promise<void> {
  assertCredentialPolicy(options.target);
  const projectName = options.name?.trim() || path.basename(path.resolve(options.root));
  if (!projectName) throw new Error("project name is required");
  const selection = await selectProjectFiles({
    root: options.root,
    includes: options.includes,
    excludes: options.excludes,
  });
  const summary = {
    projectName,
    root: selection.root,
    fileCount: selection.files.length,
    byteSize: selection.byteSize,
    excluded: [
      ".git",
      ".gitignore rules",
      ...selection.explicitExcludes,
    ],
    includedDespiteGitignore: selection.includedOverrides,
    destination: "new personal Bonfire Project",
    apiUrl: options.target.apiUrl,
    apiTrust: options.target.trust,
  };
  if (options.dryRun) {
    process.stdout.write(options.json ? `${JSON.stringify(summary)}\n` : formatSummary(summary));
    return;
  }
  if (!options.yes) {
    throw new Error("refusing to upload without --yes; confirmation belongs in the agent conversation");
  }
  if (selection.files.length === 0) throw new Error("no files were selected");

  const token = await readCredential(options.target.apiUrl);
  if (!token) {
    throw new Error(`not logged in to ${options.target.apiUrl}; run "bonfire login${loginApiUrlSuffix(options.target)}" first`);
  }

  const archive = await createSnapshotArchive(projectName, selection.files);
  if (archive.byteLength > MAX_SNAPSHOT_BYTES) {
    throw new Error("snapshot must be 100 MB or smaller");
  }
  const response = await uploadSnapshot(options.target.apiUrl, token, archive);
  if (response.status === 401) {
    if (!process.env.BONFIRE_TOKEN) await removeCredential();
    throw new Error(
      process.env.BONFIRE_TOKEN
        ? "BONFIRE_TOKEN was rejected by Bonfire"
        : `Bonfire login expired or was revoked; run "bonfire login${loginApiUrlSuffix(options.target)}" again`,
    );
  }
  const result = await response.json().catch(() => ({})) as { error?: string; projectUrl?: string };
  if (!response.ok || !result.projectUrl) {
    throw new Error(result.error || `Bonfire upload failed (${response.status})`);
  }
  process.stdout.write(`${validateProjectUrl(options.target, result.projectUrl)}\n`);
}

async function uploadSnapshot(apiUrl: string, token: string, archive: Buffer): Promise<Response> {
  return fetch(`${apiUrl}/cli/shares`, {
    method: "POST",
    redirect: "error",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/x-bonfire-snapshot",
      "Content-Length": String(archive.byteLength),
    },
    body: archive,
  });
}

function parseShareOptions(args: string[]): ShareOptions {
  const options: Omit<ShareOptions, "target"> & { apiUrl: string; allowUntrustedApi: boolean } = {
    root: process.cwd(),
    apiUrl: (process.env.BONFIRE_API_URL || DEFAULT_API_URL).replace(/\/$/, ""),
    includes: [],
    excludes: [],
    yes: false,
    dryRun: false,
    json: false,
    allowUntrustedApi: false,
  };
  let rootSet = false;
  for (let index = 0; index < args.length; index++) {
    const argument = args[index]!;
    if (argument === "--yes") options.yes = true;
    else if (argument === "--dry-run") options.dryRun = true;
    else if (argument === "--json") options.json = true;
    else if (argument === "--include") options.includes.push(requiredValue(args, ++index, argument));
    else if (argument === "--exclude") options.excludes.push(requiredValue(args, ++index, argument));
    else if (argument === "--name") options.name = requiredValue(args, ++index, argument);
    else if (argument === "--api-url") options.apiUrl = requiredValue(args, ++index, argument).replace(/\/$/, "");
    else if (argument === "--allow-untrusted-api") options.allowUntrustedApi = true;
    else if (argument.startsWith("-")) throw new Error(`unknown option: ${argument}`);
    else if (rootSet) throw new Error(`unexpected argument: ${argument}`);
    else {
      options.root = argument;
      rootSet = true;
    }
  }
  const { apiUrl, allowUntrustedApi, ...shareOptions } = options;
  return { ...shareOptions, target: resolveApiTarget(apiUrl, allowUntrustedApi) };
}

function parseLoginOptions(args: string[]): ApiTarget {
  let apiUrl = (process.env.BONFIRE_API_URL || DEFAULT_API_URL).replace(/\/$/, "");
  let allowUntrustedApi = false;
  for (let index = 0; index < args.length; index++) {
    const argument = args[index]!;
    if (argument === "--api-url") apiUrl = requiredValue(args, ++index, argument).replace(/\/$/, "");
    else if (argument === "--allow-untrusted-api") allowUntrustedApi = true;
    else throw new Error(`unknown option: ${argument}`);
  }
  return resolveApiTarget(apiUrl, allowUntrustedApi);
}

function loginApiUrlSuffix(target: ApiTarget): string {
  if (target.trust === "production") return "";
  return ` --api-url ${target.apiUrl}${target.trust === "untrusted" ? " --allow-untrusted-api" : ""}`;
}

function parseSkillOptions(args: string[]): SkillOptions {
  const options: SkillOptions = { force: false };
  for (let index = 0; index < args.length; index++) {
    const argument = args[index]!;
    if (argument === "--force") options.force = true;
    else if (argument === "--target") {
      const target = requiredValue(args, ++index, argument);
      if (target !== "codex" && target !== "claude" && target !== "all") {
        throw new Error("--target must be codex, claude, or all");
      }
      options.target = target;
    } else throw new Error(`unknown option: ${argument}`);
  }
  return options;
}

function requiredValue(args: string[], index: number, option: string): string {
  const value = args[index];
  if (!value || value.startsWith("--")) throw new Error(`${option} requires a value`);
  return value;
}

function formatSummary(summary: {
  fileCount: number;
  byteSize: number;
  excluded: string[];
  includedDespiteGitignore: string[];
  destination: string;
  apiUrl: string;
  apiTrust: ApiTarget["trust"];
}): string {
  return [
    "Ready to share:",
    `  ${summary.fileCount} files · ${formatBytes(summary.byteSize)}`,
    `  Excluded: ${summary.excluded.join(", ") || "none"}`,
    ...(summary.includedDespiteGitignore.length > 0
      ? [`  Included despite .gitignore: ${summary.includedDespiteGitignore.join(", ")}`]
      : []),
    `  Destination: ${summary.destination} via ${summary.apiUrl} (${summary.apiTrust})`,
    "",
  ].join("\n");
}

function formatBytes(bytes: number): string {
  if (bytes < 1_024) return `${bytes} B`;
  if (bytes < 1_024 ** 2) return `${(bytes / 1_024).toFixed(1)} KB`;
  return `${(bytes / 1_024 ** 2).toFixed(1)} MB`;
}

function formatSkillResults(operation: "install" | "status" | "uninstall", results: SkillResult[]): string {
  const verbs: Record<SkillResult["action"], string> = {
    installed: "installed",
    updated: "updated",
    unchanged: operation === "status" ? "status" : "already current",
    removed: "removed",
    absent: "not installed",
  };
  const lines = results.map((result) => {
    const detail = operation === "status" ? result.state : verbs[result.action];
    return `${result.target}: ${detail} (${result.path})`;
  });
  if (operation === "install" && results.some((result) => result.action !== "unchanged")) {
    lines.push("Restart the agent app or CLI to load the skill.");
  }
  return `${lines.join("\n")}\n`;
}

function helpText(): string {
  return `Usage:\n  bonfire login [--api-url URL] [--allow-untrusted-api]\n  bonfire share [project-root] [options]\n  bonfire install-skill [--target codex|claude|all] [--force]\n  bonfire skill-status [--target codex|claude|all]\n  bonfire uninstall-skill [--target codex|claude|all] [--force]\n  bonfire logout\n\nLogin options:\n  --api-url URL           Override the Bonfire API origin\n  --allow-untrusted-api   Permit a manually trusted custom HTTPS origin\n\nShare options:\n  --exclude PATH          Exclude a file or directory (repeatable)\n  --include PATH          Restore a path excluded by .gitignore (repeatable)\n  --name NAME             Name the new personal Project\n  --dry-run               Inspect selection without authenticating or uploading\n  --json                  Emit a machine-readable dry-run summary\n  --yes                   Confirm the already-reviewed upload; never prompts\n  --api-url URL           Override the Bonfire API origin\n  --allow-untrusted-api   Permit a manually trusted custom HTTPS origin\n\nTrusted API origins:\n  Production (${DEFAULT_API_URL}) and loopback URLs are allowed by default.\n  Custom origins require HTTPS and --allow-untrusted-api. BONFIRE_TOKEN is never sent to them.\n\nSkill options:\n  --target TARGET  Install for codex, claude, or all (default: detected)\n  --force          Replace or remove a modified/unmanaged skill\n`;
}

main().catch((error) => {
  process.stderr.write(`bonfire: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
