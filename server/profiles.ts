import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { profiles, type Connection } from "../shared/profiles";

// Derive identity on the host, even for direct settings writes. A renamed
// connection stays selected. A different endpoint requires fresh selection.
export const hostProfiles = {
  ...profiles,
  schema: profiles.schema.refine(({ profiles }) =>
    profiles.every(p => URL.canParse(p.endpoint)), "Invalid WebSocket URL.")
    .transform(({ profiles }) => ({ profiles: profiles.map(p => ({
      ...p, id: createHash("sha256").update(JSON.stringify([p.endpoint, p.model])).digest("hex"),
    })) }))
    .refine(({ profiles }) => new Set(profiles.map(p => p.id)).size === profiles.length &&
      new Set(profiles.map(p => p.name)).size === profiles.length,
    "Choose a unique name and endpoint/model combination."),
};

function keyFile(file: string) {
  if (!isAbsolute(file)) throw new Error("Invalid key path");
  const key = readFileSync(file, "utf8").trim();
  if (!key) throw new Error("Empty key");
  return key;
}

export class MissingConnection extends Error {}

export function managedId() {
  const url = process.env.PARAKEET_URL;
  return url ? "host:" + createHash("sha256").update(url).digest("hex") : null;
}

export function target(id: string, saved: Connection[]) {
  if (id === "host" || id.startsWith("host:")) {
    const destination = managedId();
    if (!destination || (id !== "host" && id !== destination)) throw new MissingConnection();
    const endpoint = new URL("/v1/realtime?intent=transcription", process.env.PARAKEET_URL);
    const file = process.env.PARAKEET_API_KEY_FILE;
    const key = file === undefined ? process.env.PARAKEET_API_KEY : keyFile(file);
    if (!key || endpoint.protocol !== "wss:") throw new Error("Check Parakeet host settings");
    return { endpoint, key, model: "", destination };
  }

  const profile = saved.find(p => p.id === id);
  if (!profile) throw new MissingConnection();
  // Only the host can associate a key file with an exact endpoint.
  const files = JSON.parse(process.env.DICTATION_KEY_FILES ?? "{}");
  const file = files[profile.endpoint];
  return { destination: id, endpoint: new URL(profile.endpoint), model: profile.model,
    key: file === undefined ? undefined : keyFile(file) };
}
