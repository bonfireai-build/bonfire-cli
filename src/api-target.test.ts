import assert from "node:assert/strict";
import test from "node:test";
import {
  assertCredentialPolicy,
  DEFAULT_API_URL,
  resolveApiTarget,
  validateDeviceVerificationUrl,
  validateProjectUrl,
} from "./api-target.js";

test("trusts only the exact production origin and loopback origins by default", () => {
  assert.deepEqual(resolveApiTarget(`${DEFAULT_API_URL}/`), {
    apiUrl: DEFAULT_API_URL,
    trust: "production",
  });
  assert.deepEqual(resolveApiTarget("http://localhost:3001"), {
    apiUrl: "http://localhost:3001",
    trust: "loopback",
  });
  assert.deepEqual(resolveApiTarget("https://127.0.0.1:8443/"), {
    apiUrl: "https://127.0.0.1:8443",
    trust: "loopback",
  });
  assert.deepEqual(resolveApiTarget("http://[::1]:3001"), {
    apiUrl: "http://[::1]:3001",
    trust: "loopback",
  });
});

test("rejects deceptive, insecure, and non-origin API URLs", () => {
  for (const rawUrl of [
    "https://api.bonfireai.build.evil.example",
    "https://localhost.evil.example",
    "http://evil.example",
    "file:///tmp/server",
    "https://user:password@api.bonfireai.build",
    "https://api.bonfireai.build/cli",
    "https://api.bonfireai.build?redirect=evil",
    "https://api.bonfireai.build#evil",
  ]) {
    assert.throws(() => resolveApiTarget(rawUrl), /refusing untrusted|must use|must not contain|must be an origin/);
  }
});

test("requires an explicit override for an arbitrary HTTPS API", () => {
  assert.throws(() => resolveApiTarget("https://self-hosted.example"), /--allow-untrusted-api/);
  assert.deepEqual(resolveApiTarget("https://self-hosted.example/", true), {
    apiUrl: "https://self-hosted.example",
    trust: "untrusted",
  });
  assert.throws(
    () => resolveApiTarget("http://self-hosted.example", true),
    /must use https/,
  );
});

test("never forwards BONFIRE_TOKEN to an untrusted API", () => {
  const previous = process.env.BONFIRE_TOKEN;
  process.env.BONFIRE_TOKEN = "secret";
  try {
    assert.throws(
      () => assertCredentialPolicy(resolveApiTarget("https://self-hosted.example", true)),
      /cannot be sent/,
    );
    assert.doesNotThrow(() => assertCredentialPolicy(resolveApiTarget(DEFAULT_API_URL)));
  } finally {
    if (previous === undefined) delete process.env.BONFIRE_TOKEN;
    else process.env.BONFIRE_TOKEN = previous;
  }
});

test("accepts only the production web origin and matching code for production login", () => {
  const target = resolveApiTarget(DEFAULT_API_URL);
  assert.equal(
    validateDeviceVerificationUrl(
      target,
      "https://app.bonfireai.build/device",
      "https://app.bonfireai.build/device?code=ABCD-1234",
      "ABCD-1234",
    ),
    "https://app.bonfireai.build/device?code=ABCD-1234",
  );
  assert.throws(
    () => validateDeviceVerificationUrl(
      target,
      "https://evil.example/device",
      "https://evil.example/device?code=ABCD-1234",
      "ABCD-1234",
    ),
    /production login must use/,
  );
  assert.throws(
    () => validateDeviceVerificationUrl(
      target,
      "https://app.bonfireai.build/device",
      "https://app.bonfireai.build/device?code=ATTACKER",
      "ABCD-1234",
    ),
    /expected device code/,
  );
});

test("requires loopback verification URLs for a loopback API", () => {
  const target = resolveApiTarget("http://localhost:3001");
  assert.equal(
    validateDeviceVerificationUrl(
      target,
      "http://localhost:3000/device",
      "http://localhost:3000/device?code=ABCD-1234",
      "abcd1234",
    ),
    "http://localhost:3000/device?code=ABCD-1234",
  );
  assert.throws(
    () => validateDeviceVerificationUrl(
      target,
      "https://evil.example/device",
      "https://evil.example/device?code=ABCD-1234",
      "ABCD-1234",
    ),
    /loopback browser URL/,
  );
});

test("requires internally consistent verification URLs", () => {
  const target = resolveApiTarget("https://self-hosted.example", true);
  assert.throws(
    () => validateDeviceVerificationUrl(
      target,
      "https://login.example/device",
      "https://other.example/device?code=ABCD-1234",
      "ABCD-1234",
    ),
    /inconsistent/,
  );
  assert.throws(
    () => validateDeviceVerificationUrl(
      target,
      "https://login.example/device",
      "https://login.example/device?code=ABCD-1234&next=https://evil.example",
      "ABCD-1234",
    ),
    /expected device code/,
  );
});

test("validates Project URLs against the selected API trust boundary", () => {
  assert.equal(
    validateProjectUrl(
      resolveApiTarget(DEFAULT_API_URL),
      "https://app.bonfireai.build/projects/00000000-0000-0000-0000-000000000000",
    ),
    "https://app.bonfireai.build/projects/00000000-0000-0000-0000-000000000000",
  );
  assert.throws(
    () => validateProjectUrl(
      resolveApiTarget(DEFAULT_API_URL),
      "https://app.bonfireai.build.evil.example/projects/fake",
    ),
    /production Project URL must use/,
  );
  assert.throws(
    () => validateProjectUrl(
      resolveApiTarget("http://localhost:3001"),
      "https://evil.example/projects/fake",
    ),
    /loopback origin/,
  );
});
