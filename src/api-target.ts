export const DEFAULT_API_URL = "https://api.bonfireai.build";
export const PRODUCTION_WEB_ORIGIN = "https://app.bonfireai.build";

export type ApiTrust = "production" | "loopback" | "untrusted";

export type ApiTarget = {
  apiUrl: string;
  trust: ApiTrust;
};

export function resolveApiTarget(rawApiUrl: string, allowUntrusted = false): ApiTarget {
  let url: URL;
  try {
    url = new URL(rawApiUrl);
  } catch {
    throw new Error(`invalid Bonfire API URL: ${rawApiUrl}`);
  }
  if (url.username || url.password) {
    throw new Error("Bonfire API URLs must not contain credentials");
  }
  if (url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Bonfire API URL must be an origin without a path, query, or fragment");
  }

  if (url.origin === DEFAULT_API_URL) {
    return { apiUrl: DEFAULT_API_URL, trust: "production" };
  }
  if (isLoopbackHostname(url.hostname)) {
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error("loopback Bonfire API URLs must use http or https");
    }
    return { apiUrl: url.origin, trust: "loopback" };
  }
  if (url.protocol !== "https:") {
    throw new Error("non-loopback Bonfire API URLs must use https");
  }
  if (!allowUntrusted) {
    throw new Error(
      `refusing untrusted Bonfire API origin ${url.origin}; use --allow-untrusted-api only for a server you personally trust`,
    );
  }
  return { apiUrl: url.origin, trust: "untrusted" };
}

export function assertCredentialPolicy(target: ApiTarget): void {
  if (target.trust === "untrusted" && process.env.BONFIRE_TOKEN?.trim()) {
    throw new Error("BONFIRE_TOKEN cannot be sent to an untrusted API origin");
  }
}

export function validateDeviceVerificationUrl(
  target: ApiTarget,
  verificationUri: string,
  verificationUriComplete: string,
  userCode: string,
): string {
  const base = parseHttpUrl(verificationUri, "verification URI");
  const complete = parseHttpUrl(verificationUriComplete, "complete verification URI");
  if (base.username || base.password || complete.username || complete.password) {
    throw new Error("Bonfire verification URLs must not contain credentials");
  }
  if (base.hash || complete.hash) {
    throw new Error("Bonfire verification URLs must not contain fragments");
  }
  if (base.origin !== complete.origin || base.pathname !== "/device" || complete.pathname !== "/device") {
    throw new Error("Bonfire returned inconsistent verification URLs");
  }
  if (base.search) {
    throw new Error("Bonfire verification URI must not contain a query");
  }
  const parameters = [...complete.searchParams.keys()];
  const codes = complete.searchParams.getAll("code");
  if (parameters.length !== 1 || parameters[0] !== "code" || codes.length !== 1
      || normalizeCode(codes[0]!) !== normalizeCode(userCode)) {
    throw new Error("Bonfire verification URL does not contain the expected device code");
  }

  if (target.trust === "production" && base.origin !== PRODUCTION_WEB_ORIGIN) {
    throw new Error(`Bonfire production login must use ${PRODUCTION_WEB_ORIGIN}`);
  }
  if (target.trust === "loopback" && !isLoopbackHostname(base.hostname)) {
    throw new Error("local Bonfire login must use a loopback browser URL");
  }
  if (target.trust === "untrusted" && base.protocol !== "https:") {
    throw new Error("untrusted Bonfire verification URLs must use https");
  }
  return complete.toString();
}

export function validateProjectUrl(target: ApiTarget, projectUrl: string): string {
  const url = parseHttpUrl(projectUrl, "Project URL");
  if (url.username || url.password || url.search || url.hash || !/^\/projects\/[^/]+$/.test(url.pathname)) {
    throw new Error("Bonfire returned an invalid Project URL");
  }
  if (target.trust === "production" && url.origin !== PRODUCTION_WEB_ORIGIN) {
    throw new Error(`Bonfire production Project URL must use ${PRODUCTION_WEB_ORIGIN}`);
  }
  if (target.trust === "loopback" && !isLoopbackHostname(url.hostname)) {
    throw new Error("local Bonfire Project URL must use a loopback origin");
  }
  if (target.trust === "untrusted" && url.protocol !== "https:") {
    throw new Error("untrusted Bonfire Project URLs must use https");
  }
  return url.toString();
}

export function isLoopbackHostname(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

function parseHttpUrl(rawUrl: string, label: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error(`Bonfire returned an invalid ${label}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`Bonfire ${label} must use http or https`);
  }
  return url;
}

function normalizeCode(code: string): string {
  return code.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
}
