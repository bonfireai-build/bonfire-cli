import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

const packageJson = readJson("package.json");
const portableManifest = readJson("plugin.json");
const codexManifest = readJson(".codex-plugin/plugin.json");
const marketplace = readJson(".agents/plugins/marketplace.json");
const skill = readFileSync("skills/bonfire-share/SKILL.md", "utf8");

assert.equal(
  portableManifest.$schema,
  "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "plugin.json must target Agent Plugins 1.0.0",
);
assert.equal(portableManifest.name, "bonfire");
assert.equal(portableManifest.version, packageJson.version);
assert.equal(codexManifest.name, portableManifest.name);
assert.equal(codexManifest.version, packageJson.version);
assert.equal(codexManifest.skills, "./skills/");
assert.equal(marketplace.name, portableManifest.name);
assert.equal(marketplace.plugins.length, 1);
assert.equal(marketplace.plugins[0]?.name, portableManifest.name);
assert.equal(marketplace.plugins[0]?.source?.path, "./");
assert.match(skill, /^---\n[\s\S]*?^name: bonfire-share$/m);
assert.match(skill, /^---\n[\s\S]*?^description: .+$/m);

process.stdout.write("Agent Plugin manifests and skill are consistent.\n");
