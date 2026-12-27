import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const listen = defineSubscription({
  name: "dictation.listen",
  input: z.string().nullable(),
  event: z.union([
    z.object({ stream: z.string().nullable(), destination: z.string() }),
    z.object({ text: z.string() }),
    z.object({ failed: z.literal(true) }),
  ]),
});

export const audio = defineRpc({
  name: "dictation.audio",
  input: z.object({
    stream: z.string(),
    chunks: z.array(z.string()).max(32),
  }),
  output: z.string().nullable(),
});
