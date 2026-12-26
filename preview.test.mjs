import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createPreview } from "./client/preview.ts";

test("only the current recording updates the preview and native controls still work", async () => {
  const events = new EventEmitter();
  const on = (name, listener) => {
    events.on(name, listener);
    return () => events.off(name, listener);
  };
  const client = {
    on,
    subscribeConnectionStatus: listener => on("connection", listener),
    async startDictationStream(id) { return id; },
    cancelDictationStream(id) { return id; },
    finishDictationStream(id, seq) { return [id, seq]; },
  };
  let text;
  const preview = createPreview(client, value => { text = value; });
  const dispose = preview.mount();
  const partial = (dictationId, text) =>
    events.emit("dictation_stream_partial", { payload: { dictationId, text } });

  const input = preview.scoped;
  assert.equal(await input.startDictationStream("a"), "a");
  partial("a", "Pace");
  partial("a", "Paseo");
  partial("another chat", "ignore");
  assert.equal(text, "Paseo");
  events.emit("connection", { status: "disconnected" });
  partial("a", "late");
  assert.equal(text, "");
  await input.startDictationStream("b");
  partial("b", "next");
  assert.equal(text, "next");
  assert.equal(input.cancelDictationStream("b"), "b");
  assert.equal(text, "");
  await input.startDictationStream("c");
  partial("c", "ready");
  assert.deepEqual(input.finishDictationStream("c", 4), ["c", 4]);
  assert.equal(text, "");
  dispose();
  assert.deepEqual(events.eventNames(), []);
});
