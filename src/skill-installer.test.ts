import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  detectSkillTargets,
  installSkill,
  skillStatus,
  uninstallSkill,
  type SkillEnvironment,
} from "./skill-installer.js";

const packagedSkill = fileURLToPath(new URL("../skills/bonfire-share", import.meta.url));

test("installs, upgrades, protects modifications, and uninstalls the bundled skill", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "bonfire-skill-test-"));
  try {
    const environment = await testEnvironment(root);
    const destination = path.join(environment.targetHomes.codex, "skills", "bonfire-share");

    const installed = await installSkill(["codex"], { environment });
    assert.equal(installed[0]?.action, "installed");
    assert.equal(
      await readFile(path.join(destination, "SKILL.md"), "utf8"),
      await readFile(path.join(environment.bundledSkillDir, "SKILL.md"), "utf8"),
    );
    assert.equal((await skillStatus(["codex"], environment))[0]?.state, "current");

    await writeFile(path.join(environment.bundledSkillDir, "SKILL.md"), "\nNew packaged version.\n", { flag: "a" });
    assert.equal((await skillStatus(["codex"], environment))[0]?.state, "outdated");
    assert.equal((await installSkill(["codex"], { environment }))[0]?.action, "updated");

    await writeFile(path.join(destination, "SKILL.md"), "\nLocal customization.\n", { flag: "a" });
    assert.equal((await skillStatus(["codex"], environment))[0]?.state, "modified");
    await assert.rejects(installSkill(["codex"], { environment }), /--force to replace/);
    await assert.rejects(uninstallSkill(["codex"], { environment }), /--force to remove/);

    assert.equal((await installSkill(["codex"], { environment, force: true }))[0]?.action, "updated");
    assert.equal((await uninstallSkill(["codex"], { environment }))[0]?.action, "removed");
    assert.equal((await skillStatus(["codex"], environment))[0]?.state, "missing");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("detects existing agent homes and falls back to Codex", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "bonfire-skill-detection-test-"));
  try {
    const environment = await testEnvironment(root);
    assert.deepEqual(await detectSkillTargets(environment), ["codex"]);
    await mkdir(environment.targetHomes.claude, { recursive: true });
    assert.deepEqual(await detectSkillTargets(environment), ["claude"]);
    await mkdir(environment.targetHomes.codex, { recursive: true });
    assert.deepEqual(await detectSkillTargets(environment), ["codex", "claude"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function testEnvironment(root: string): Promise<SkillEnvironment> {
  const bundledSkillDir = path.join(root, "bundled-skill");
  await cp(packagedSkill, bundledSkillDir, { recursive: true });
  return {
    bundledSkillDir,
    configDir: path.join(root, "bonfire-config"),
    targetHomes: {
      codex: path.join(root, "codex-home"),
      claude: path.join(root, "claude-home"),
    },
  };
}
