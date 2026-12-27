import { readFileSync } from "node:fs";

const expected = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).engines.node;
const actual = process.versions.node;
if (actual !== expected || typeof globalThis.WebSocket !== "function") {
  console.error(`Node.js ${expected} with native WebSocket is required; found ${actual}.`);
  process.exit(1);
}
console.log(`Node.js ${actual}: native WebSocket available`);
