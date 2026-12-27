import type { PluginServerContext } from "@getpaseo/plugin/server";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { audio, listen } from "./shared/dictation";
import { openSession } from "./server/session";

function apiKey() {
  const file = process.env.PARAKEET_API_KEY_FILE;
  if (file === undefined) return process.env.PARAKEET_API_KEY;
  if (!isAbsolute(file)) throw new Error("Parakeet key file must use an absolute path");
  try {
    return readFileSync(file, "utf8").trim();
  } catch {
    // Keep host paths out of errors returned to mobile clients.
    throw new Error("Cannot read the Parakeet key file");
  }
}

export default function contribute(plugin: PluginServerContext) {
  const sessions = new Map<string, ReturnType<typeof openSession>>();
  plugin.handle(listen, (_, { push }) => {
    const url = process.env.PARAKEET_URL;
    if (!url) {
      return push({ stream: null });
    }
    const key = apiKey();
    const endpoint = new URL("/v1/realtime?intent=transcription", url);
    if (!key || endpoint.protocol !== "wss:") throw new Error("Check Parakeet host settings");
    const stream = randomUUID();
    // Node 24's WebSocket accepts headers in its options.
    const socket = new WebSocket(endpoint, { headers: { Authorization: `Bearer ${key}` } } as any);
    const send = (event: Parameters<typeof push>[0]) => {
      void push(event).catch(dispose);
    };
    const session = openSession(socket, () => send({ stream }),
      text => send({ text }), () => send({ failed: true }));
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
