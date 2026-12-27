// Run with the installed @getpaseo/server directory. No running daemon is used.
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
const runtime = bindTestSessionHost(new PluginRuntime(
  require("pino")({ level: "silent" }), require("./package.json").version,
));
try {
  await runtime.startPlugin(id, import.meta.dirname);
  const subscription = runtime.startSubscription(id, "dictation.listen", null);
  await subscription.ready;
  const events = [];
  await new Promise((resolve, reject) => subscription.attach({
    event: event => events.push(event),
    closed: error => error ? reject(new Error(error)) : resolve(),
  }));
  assert.deepEqual(events, [{ stream: null }]);
  assert.equal(await runtime.stopPluginById(id), true);
} finally {
  await runtime.stopAll();
}
