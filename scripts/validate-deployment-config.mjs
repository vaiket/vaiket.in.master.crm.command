import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const read = path => readFileSync(join(root, path), "utf8");
const packageJson = JSON.parse(read("package.json"));
const crmUnit = read("infra/systemd/vaiket-crm.service");
const voiceUnit = read("infra/systemd/vaiket-voice.service");
const ingress = read("infra/cloudflared/vaiket-named-tunnel.example.yml");
const activation = read("infra/deploy/activate-release.sh");
const preparation = read("infra/deploy/prepare-release.sh");
const commonEnv = read("infra/deploy/common.env.example");
const productionEnvCheck = read("scripts/check-production-env.mjs");
const monitor = read("scripts/monitor-local.mjs");

assert.equal(packageJson.engines.node, "24.13.0");
assert.match(packageJson.scripts.start, /next start -H 127\.0\.0\.1 -p 5000$/);
assert.doesNotMatch(packageJson.scripts.start, /check-production-env\.mjs --disabled/);
assert.match(packageJson.scripts.build, /^node scripts\/check-clean-build-env\.mjs && next build$/);
assert.match(crmUnit, /^WorkingDirectory=\/opt\/vaiket\/current$/m);
assert.match(voiceUnit, /^WorkingDirectory=\/opt\/vaiket\/current$/m);
assert.match(crmUnit, /^ExecStart=.*next start -H 127\.0\.0\.1 -p 5000$/m);
assert.match(crmUnit, /^ExecStartPre=.*check-production-env\.mjs$/m);
assert.match(voiceUnit, /^ExecStartPre=.*check-production-env\.mjs --edge --disabled$/m);
assert.match(voiceUnit, /^ExecStart=.*backend\/vobiz-edge\/server\.ts$/m);
assert.match(crmUnit, /node-v24\.13\.0/);
assert.match(voiceUnit, /node-v24\.13\.0/);
assert.match(ingress, /hostname: command\.vaiket\.in\s+service: http:\/\/127\.0\.0\.1:5000/);
assert.match(ingress, /hostname: voice\.vaiket\.in\s+service: http:\/\/127\.0\.0\.1:8787/);
assert.match(ingress, /service: http_status:404/);
assert.match(commonEnv, /^VOBIZ_CRM_INTERNAL_ORIGIN=http:\/\/127\.0\.0\.1:5000$/m);
assert.match(commonEnv, /^CRM_PUBLIC_ORIGIN=https:\/\/command\.vaiket\.in$/m);
assert.match(commonEnv, /^VOBIZ_EDGE_PORT=8787$/m);
assert.match(productionEnvCheck, /VOBIZ_CRM_INTERNAL_ORIGIN !== "http:\/\/127\.0\.0\.1:5000"/);
assert.match(productionEnvCheck, /CRM_PUBLIC_ORIGIN !== "https:\/\/command\.vaiket\.in"/);
assert.match(read("backend/vobiz-edge/server.ts"), /NODE_ENV === "production" \? "http:\/\/127\.0\.0\.1:5000" : "http:\/\/127\.0\.0\.1:3000"/);
assert.match(read("app/api/telephony/vobiz/calls/route.ts"), /NODE_ENV === "production" \? "http:\/\/127\.0\.0\.1:5000" : "http:\/\/127\.0\.0\.1:3000"/);
assert.match(monitor, /\["crm", "http:\/\/127\.0\.0\.1:5000\/api\/health\/ready"\]/);
assert.match(activation, /http:\/\/127\.0\.0\.1:5000\/api\/health\/ready/);
assert.match(activation, /http:\/\/127\.0\.0\.1:8787\/healthz/);
assert.match(activation, /root=\/opt\/vaiket/);
assert.match(activation, /trap rollback_on_exit EXIT/);
assert.match(activation, /previous == "\$root\/releases\/"\*/);
assert.match(preparation, /release="\/opt\/vaiket\/releases\/\$version"/);
assert.match(preparation, /for file in \.env \.env\.local \.env\.production \.env\.production\.local/);
assert.match(preparation, /entries=\$\(tar -tzf "\$archive"\)/);
assert.match(preparation, /npm run build/);
for (const [path, content] of [
  ["infra/systemd/vaiket-crm.service", crmUnit],
  ["infra/cloudflared/vaiket-named-tunnel.example.yml", ingress],
  ["infra/deploy/common.env.example", commonEnv],
  ["infra/deploy/activate-release.sh", activation],
  ["scripts/check-production-env.mjs", productionEnvCheck],
  ["scripts/monitor-local.mjs", monitor],
]) assert.doesNotMatch(content, /127\.0\.0\.1:3000/, `${path} must not point CRM traffic at the SaaS port`);

const restartedUnits = [...activation.matchAll(/\bsystemctl restart ([^\n]+)/g)]
  .map(([, command]) => command.split(/\s*\|\||\s*;/)[0].trim().split(/\s+/));
assert.ok(restartedUnits.length >= 1);
assert.equal((activation.match(/\bsystemctl\b/g) ?? []).length, restartedUnits.length);
for (const units of restartedUnits) assert.deepEqual(units, ["vaiket-crm.service", "vaiket-voice.service"]);
assert.doesNotMatch(preparation, /\bsystemctl\b/);
assert.doesNotMatch(activation, /vaiket-saas|systemctl (?:stop|restart|disable) (?:--\S+\s+)*\*/);

console.log("Deployment configuration valid: CRM 5000, Voice 8787, shared /opt/vaiket/current release, SaaS service untouched.");
