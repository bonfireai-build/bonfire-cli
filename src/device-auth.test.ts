import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { DEFAULT_API_URL, resolveApiTarget } from "./api-target.js";
import { readCredential, writeCredential } from "./credentials.js";
import { loginToBonfire } from "./device-auth.js";

const target = resolveApiTarget(DEFAULT_API_URL);

test("logs in once and reuses a valid stored credential", async () => {
  await withIsolatedCredentials(async () => {
    let authorizations = 0;
    const fetchImpl = (async (_input: string | URL | Request, init?: RequestInit) => {
      assert.equal(init?.redirect, "error");
      const token = new Headers(init?.headers).get("authorization");
      return new Response(null, { status: token === "Bearer fresh-token" ? 200 : 401 });
    }) as typeof fetch;
    const authorize = async () => {
      authorizations += 1;
      return "fresh-token";
    };

    assert.equal(
      await loginToBonfire(target, { fetchImpl, authorize }),
      "logged-in",
    );
    assert.equal(await readCredential(DEFAULT_API_URL), "fresh-token");
    assert.equal(
      await loginToBonfire(target, { fetchImpl, authorize }),
      "already-logged-in",
    );
    assert.equal(authorizations, 1);
  });
});

test("replaces a revoked stored credential through device authorization", async () => {
  await withIsolatedCredentials(async () => {
    await writeCredential({ apiUrl: DEFAULT_API_URL, accessToken: "revoked-token" });
    const fetchImpl = (async (_input: string | URL | Request, init?: RequestInit) => {
      const token = new Headers(init?.headers).get("authorization");
      return new Response(null, { status: token === "Bearer replacement-token" ? 200 : 401 });
    }) as typeof fetch;

    assert.equal(
      await loginToBonfire(target, {
        fetchImpl,
        authorize: async () => "replacement-token",
      }),
      "logged-in",
    );
    assert.equal(await readCredential(DEFAULT_API_URL), "replacement-token");
  });
});

test("does not hide a rejected BONFIRE_TOKEN behind browser authorization", async () => {
  await withIsolatedCredentials(async () => {
    process.env.BONFIRE_TOKEN = "rejected-environment-token";
    await assert.rejects(
      loginToBonfire(target, {
        fetchImpl: (async () => new Response(null, { status: 401 })) as typeof fetch,
        authorize: async () => {
          throw new Error("browser authorization should not run");
        },
      }),
      /BONFIRE_TOKEN was rejected/,
    );
  });
});

test("blocks BONFIRE_TOKEN before contacting an untrusted API", async () => {
  await withIsolatedCredentials(async () => {
    process.env.BONFIRE_TOKEN = "environment-token";
    let contacted = false;
    await assert.rejects(
      loginToBonfire(resolveApiTarget("https://self-hosted.example", true), {
        fetchImpl: (async () => {
          contacted = true;
          return new Response(null, { status: 200 });
        }) as typeof fetch,
        authorize: async () => {
          contacted = true;
          return "token";
        },
      }),
      /cannot be sent to an untrusted API/,
    );
    assert.equal(contacted, false);
  });
});

async function withIsolatedCredentials(run: () => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), "bonfire-login-test-"));
  const previousConfigDir = process.env.BONFIRE_CONFIG_DIR;
  const previousToken = process.env.BONFIRE_TOKEN;
  process.env.BONFIRE_CONFIG_DIR = root;
  delete process.env.BONFIRE_TOKEN;
  try {
    await run();
  } finally {
    restoreEnvironment("BONFIRE_CONFIG_DIR", previousConfigDir);
    restoreEnvironment("BONFIRE_TOKEN", previousToken);
    await rm(root, { recursive: true, force: true });
  }
}

function restoreEnvironment(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
