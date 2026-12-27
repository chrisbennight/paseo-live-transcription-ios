import type { PluginServerContext } from "@getpaseo/plugin/server";
import { randomUUID } from "node:crypto";
import { audio, listen } from "./shared/dictation";
import { configured, testConnection } from "./shared/profiles";
import { hostProfiles, managedId, MissingConnection, target } from "./server/profiles";
import { openSession } from "./server/session";

export default function contribute(plugin: PluginServerContext) {
  const sessions = new Map<string, ReturnType<typeof openSession>>();
  const profiles = plugin.registerSettings(hostProfiles);
  plugin.handle(configured, managedId);

  async function dial(id: string) {
    try {
      const settings = id === "host" || id.startsWith("host:") ? null : await profiles.read();
      const { endpoint, key, model, destination } = target(id, settings?.status === "ready" ? settings.values.profiles : []);
      // Node 24's WebSocket rejects redirects and accepts headers in its options.
      const socket = key ? new WebSocket(endpoint, { headers: { Authorization: `Bearer ${key}` } } as any)
        : new WebSocket(endpoint);
      return { socket, model, destination };
    } catch (error) {
      // Neither host paths nor secrets should be exposed by RPC errors.
      throw new Error(error instanceof MissingConnection
        ? "Connection removed or changed. Select a saved connection."
        : "Check the host URL and API key file settings.");
    }
  }

  plugin.handle(testConnection, async id => {
    const opened = await dial(id).catch((error: Error) => error.message);
    if (typeof opened === "string") return opened;
    const { socket, model } = opened;
    return new Promise<string>(resolve => {
      const session = openSession(socket, status => {
        session.close();
        resolve(status);
      }, () => {}, resolve, model);
    });
  });

  plugin.handle(listen, async (id, { push }) => {
    // Older installed clients still send null for the original host default.
    if (id === "paseo" || (id === null && !process.env.PARAKEET_URL)) {
      return push({ stream: null, destination: "paseo" });
    }
    const { socket, model, destination } = await dial(id ?? "host");
    const stream = randomUUID();
    const send = (event: Parameters<typeof push>[0]) => {
      void push(event).catch(dispose);
    };
    const session = openSession(socket, () => send({ stream, destination }),
      text => send({ text }), () => send({ failed: true }), model);
    sessions.set(stream, session);
    function dispose() {
      sessions.delete(stream);
      session.close();
    }
    return dispose;
  });
  plugin.handle(audio, ({ stream, chunks }) => {
    const session = sessions.get(stream);
    if (!session) throw new Error("Dictation ended");
    return session.write(chunks);
  });
  return () => {
    for (const session of sessions.values()) session.close();
    sessions.clear();
  };
}
