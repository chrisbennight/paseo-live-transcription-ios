// Run with the installed @getpaseo/server directory. No running daemon is used.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const server = resolve(process.argv[2]);
const require = createRequire(resolve(server, "package.json"));
const plugins = resolve(server, "dist/server/server/plugins");
const { PluginRuntime } = await import(`${plugins}/runtime.js`);
const { bindTestSessionHost } = await import(`${plugins}/test-fixtures/plugin-service-harness.js`);
const { id } = require(resolve(import.meta.dirname, "paseo-plugin.json"));
delete process.env.PARAKEET_URL;
const settingsDirectory = mkdtempSync(resolve(tmpdir(), "paseo-profiles-"));
const runtime = bindTestSessionHost(new PluginRuntime(
  require("pino")({ level: "silent" }), require("./package.json").version, { settingsDirectory, dataDirectory: resolve(settingsDirectory, "data") },
));
try {
  await runtime.startPlugin(id, import.meta.dirname);
  const read = () => runtime.invoke(id, "settings.connections.read", {});
  const save = (revision, profiles) => runtime.invoke(id, "settings.connections.write",
    { revision, values: { profiles } });
  const initial = await read();
  const first = { name: "First", endpoint: "wss://example.org/custom?intent=transcription&deployment=en%2Fus", model: "asr" };
  assert.equal((await save(initial.revision, [{ ...first, endpoint: "wss://example.org/?key=x" }])).status, "invalid");
  const saved = await save(initial.revision, [first]);
  assert.equal(saved.status, "saved");
  const profile = saved.values.profiles[0];
  assert.ok(profile.id);
  assert.deepEqual((await read()).values.profiles, [profile]);
  const changed = await save(saved.revision, [{ ...profile, endpoint: "wss://example.org/other" }]);
  assert.notEqual(changed.values.profiles[0].id, profile.id);
  assert.match(await runtime.invoke(id, "dictation.test", profile.id), /removed or changed/);
  const subscription = runtime.startSubscription(id, "dictation.listen", null);
  await subscription.ready;
  const events = [];
  await new Promise((resolve, reject) => subscription.attach({
    event: event => events.push(event),
    closed: error => error ? reject(new Error(error)) : resolve(),
  }));
  assert.deepEqual(events, [{ stream: null, destination: "paseo" }]);
  assert.equal(await runtime.stopPluginById(id), true);
} finally {
  await runtime.stopAll();
  rmSync(settingsDirectory, { recursive: true });
}
