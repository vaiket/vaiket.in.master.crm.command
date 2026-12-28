import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
assert.equal(process.versions.node, manifest.engines.node);
assert.equal(lock.name, manifest.name);
assert.deepEqual(lock.packages[""].dependencies, manifest.dependencies);
assert.deepEqual(lock.packages[""].devDependencies, manifest.devDependencies);
for (const name of [...Object.keys(manifest.dependencies), ...Object.keys(manifest.devDependencies)]) {
  assert.ok(lock.packages[`node_modules/${name}`], `Missing lockfile entry: ${name}`);
  assert.ok(existsSync(join(root, "node_modules", name, "package.json")), `Missing installed package: ${name}`);
}
for (const name of ["next", "ws", "dotenv", "tsx"]) assert.ok(lock.packages[`node_modules/${name}`]);
console.log(`Runtime dependencies complete: ${Object.keys(manifest.dependencies).length} production and ${Object.keys(manifest.devDependencies).length} development top-level packages match the lockfile and local installation.`);
