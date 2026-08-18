import { spawn } from "node:child_process";
import { hostname, platform } from "node:os";
import {
  assertCredentialPolicy,
  type ApiTarget,
  validateDeviceVerificationUrl,
} from "./api-target.js";
import { readCredential, removeCredential, writeCredential } from "./credentials.js";

type LoginDependencies = {
  fetchImpl?: typeof fetch;
  authorize?: (target: ApiTarget) => Promise<string>;
};

export type LoginResult = "already-logged-in" | "logged-in";

export async function loginToBonfire(
  target: ApiTarget,
  dependencies: LoginDependencies = {},
): Promise<LoginResult> {
  assertCredentialPolicy(target);
  const { apiUrl } = target;
  const fetchImpl = dependencies.fetchImpl ?? fetch;
  const existing = await readCredential(apiUrl);
  if (existing) {
    if (await credentialIsValid(apiUrl, existing, fetchImpl)) return "already-logged-in";
    if (process.env.BONFIRE_TOKEN) {
      throw new Error("BONFIRE_TOKEN was rejected by Bonfire");
    }
    await removeCredential();
  }

  const token = await (dependencies.authorize ?? authorizeDevice)(target);
  if (!await credentialIsValid(apiUrl, token, fetchImpl)) {
    throw new Error("Bonfire rejected the newly authorized CLI credential");
  }
  await writeCredential({ apiUrl, accessToken: token });
  return "logged-in";
}

export async function credentialIsValid(
  apiUrl: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const response = await fetchImpl(`${apiUrl}/cli/session`, {
    headers: { Authorization: `Bearer ${token}` },
    redirect: "error",
  });
  if (response.ok) return true;
  if (response.status === 401) return false;
  const result = await response.json().catch(() => ({})) as { error?: string };
  throw new Error(result.error || `could not verify Bonfire login (${response.status})`);
}

export async function authorizeDevice(target: ApiTarget): Promise<string> {
  const { apiUrl } = target;
  const started = await fetch(`${apiUrl}/cli/device/authorizations`, {
    method: "POST",
    redirect: "error",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ deviceName: `${hostname()} (${platform()})` }),
  });
  const flow = await started.json().catch(() => ({})) as {
    error?: string;
    deviceCode?: string;
    userCode?: string;
    verificationUri?: string;
    verificationUriComplete?: string;
    expiresIn?: number;
    interval?: number;
  };
  if (!started.ok || !flow.deviceCode || !flow.userCode || !flow.verificationUri
      || !flow.verificationUriComplete) {
    throw new Error(flow.error || "could not start Bonfire device authorization");
  }
  const verificationUrl = validateDeviceVerificationUrl(
    target,
    flow.verificationUri,
    flow.verificationUriComplete,
    flow.userCode,
  );
  process.stderr.write(
    `Authorize Bonfire CLI for ${apiUrl} at:\n${verificationUrl}\nCode: ${flow.userCode}\n`,
  );
  if (target.trust === "untrusted") {
    process.stderr.write("Warning: untrusted API override enabled; open the URL manually only if you trust this server.\n");
  } else {
    openBrowser(verificationUrl);
  }
  const deadline = Date.now() + (flow.expiresIn ?? 600) * 1_000;
  const interval = Math.max(1, flow.interval ?? 3) * 1_000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, interval));
    const response = await fetch(`${apiUrl}/cli/device/token`, {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deviceCode: flow.deviceCode }),
    });
    const result = await response.json().catch(() => ({})) as { error?: string; accessToken?: string };
    if (response.status === 202 && result.error === "authorization_pending") continue;
    if (!response.ok || !result.accessToken) {
      throw new Error(result.error || "Bonfire device authorization failed");
    }
    return result.accessToken;
  }
  throw new Error("Bonfire device authorization expired");
}

function openBrowser(url: string): void {
  const command = platform() === "darwin" ? "open" : platform() === "win32" ? "cmd" : "xdg-open";
  const args = platform() === "win32" ? ["/c", "start", "", url] : [url];
  try {
    const child = spawn(command, args, { detached: true, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
  } catch {
    // The activation URL was already printed; headless use remains fully supported.
  }
}
