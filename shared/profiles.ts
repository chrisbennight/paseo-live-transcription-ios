import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

// Only public routing options belong in shared settings. The host also
// parses the URL before saving it (React Native's URL support varies).
const route = /^(intent|model|language|version|api-version|deployment)=(?:[\w.:-]|%[0-9a-fA-F]{2})+$/;
const endpoint = z.string().trim().refine(value => {
  const [path, query, ...extra] = value.split("?");
  return !extra.length && /^wss:\/\/[^\s@/?#\\]+(?:\/[^\s?#\\]*)?$/.test(path) &&
    (query === undefined || query.split("&").every(pair => route.test(pair)));
}, "Use wss:// without credentials. Allowed options include intent, model, language, version and deployment.");

export const connection = z.object({
  name: z.string().trim().min(1, "Give the connection a name."),
  endpoint,
  model: z.string().trim(),
  id: z.string().default(""),
});
export type Connection = z.output<typeof connection>;

export const profiles = defineSettings({
  id: "connections", version: 1, scope: "host",
  schema: z.object({ profiles: z.array(connection).default([]) }),
});

export const selection = defineSettings({
  id: "selection", version: 1, scope: "device",
  schema: z.object({ hosts: z.record(z.string(), z.string()).default({}) }),
});

export const configured = defineRpc({
  name: "dictation.configured", input: z.null(), output: z.string().nullable(),
});

export const testConnection = defineRpc({
  name: "dictation.test", input: z.string(), output: z.string(),
});
