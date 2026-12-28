import { existsSync } from "node:fs";

const localEnvironmentFiles = [".env", ".env.local", ".env.production", ".env.production.local"];
const present = localEnvironmentFiles.filter(file => existsSync(file));
if (present.length) {
  console.error(`Production build refuses local environment files: ${present.join(", ")}`);
  process.exit(1);
}
console.log("Production build environment files: none");
