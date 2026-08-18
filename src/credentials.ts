import { mkdir, readFile, rename, rm, writeFile, chmod } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

type CredentialDocument = { apiUrl: string; accessToken: string };

export function bonfireConfigDir(): string {
  return process.env.BONFIRE_CONFIG_DIR?.trim() || path.join(homedir(), ".config", "bonfire");
}

function credentialPath(): string {
  return path.join(bonfireConfigDir(), "credentials.json");
}

export async function readCredential(apiUrl: string): Promise<string | null> {
  const environmentToken = process.env.BONFIRE_TOKEN?.trim();
  if (environmentToken) return environmentToken;
  try {
    const document = JSON.parse(await readFile(credentialPath(), "utf8")) as CredentialDocument;
    return document.apiUrl === apiUrl && typeof document.accessToken === "string"
      ? document.accessToken
      : null;
  } catch {
    return null;
  }
}

export async function writeCredential(document: CredentialDocument): Promise<void> {
  const target = credentialPath();
  await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const temporary = `${target}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(document)}\n`, { mode: 0o600 });
  await chmod(temporary, 0o600);
  await rename(temporary, target);
}

export async function removeCredential(): Promise<void> {
  await rm(credentialPath(), { force: true });
}
