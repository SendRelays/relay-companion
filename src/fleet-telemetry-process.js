// First: started as an Electron app instead of Node, re-run as Node and quit.
import "../bootstrap/electron-as-node.cjs";
import fs from "node:fs";
import { collectCompanionFleetTelemetry, encodeCompanionFleetTelemetry, MAX_FULL_REPORT_BYTES } from "./fleet-telemetry.js";
import { normalizeUpdateChannel } from "./config.js";
import runtimeHealth from "../bootstrap/runtime-health.cjs";
import installationHealth from "../bootstrap/installation-health.cjs";

// One report, then exit. fleet-telemetry-background.js starts this with the
// context as JSON on stdin and reads { header, full } as JSON from stdout.
let input = "";
for await (const chunk of process.stdin.setEncoding("utf8")) input += chunk;
const context = JSON.parse(input);

// Resolve channel metadata without hydrating credentials or migrating config.
// All expensive filesystem work stays here; process enumeration was collected
// asynchronously by the parent and must never be repeated here.
let config = {};
try { config = JSON.parse(fs.readFileSync(context.configFile, "utf8")); }
catch (error) { if (error.code !== "ENOENT") throw error; }
const commands = runtimeHealth.parseRuntimeProcessCommands(context.processOutput, process.platform);
const report = collectCompanionFleetTelemetry({
  homeDir: context.homeDir,
  updateStatePath: context.updateStatePath,
  channel: normalizeUpdateChannel(process.env.RELAY_UPDATE_CHANNEL || config?.updateChannel),
  collectHealth: options => installationHealth.collectInstallationHealth({ ...options, commands }),
});
// The header is bounded at 4096 bytes and may shed detail; the whole report
// goes separately in a request body (POST /v1/devices/telemetry), so nothing
// is lost to the header budget. A shed header is no longer a failure.
const full = JSON.stringify(report);
process.stdout.write(JSON.stringify({
  header: encodeCompanionFleetTelemetry(report),
  full: Buffer.byteLength(full, "utf8") <= MAX_FULL_REPORT_BYTES ? full : "",
}));
