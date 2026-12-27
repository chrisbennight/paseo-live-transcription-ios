import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

// Only public routing options belong in shared settings. The host also
// parses the URL before saving it (React Native's URL support varies).
const endpoint = z.string().trim().regex(
  /^wss:\/\/[^\s@/?#\\]+(?:\/[^\s?#\\]*)?(?:\?(?:intent|model|language|version|api-version)=[\w.:-]+(?:&(?:intent|model|language|version|api-version)=[\w.:-]+)*)?$/,
  "Use a wss:// URL without credentials. Only intent, model, language and version options are supported.",
);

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
  name: "dictation.configured", input: z.null(), output: z.boolean(),
});

export const testConnection = defineRpc({
  name: "dictation.test", input: z.string(), output: z.string(),
});
