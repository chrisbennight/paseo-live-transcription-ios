import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createPreview } from "./client/preview.ts";

function record(text = "", start = text.length, end = start) {
  const events = new EventEmitter();
  const on = (name, listener) => {
    events.on(name, listener);
    return () => events.off(name, listener);
  };
  let draft = text;
  let selection = { start, end };
  const editor = {
    getInputSnapshot: () => ({ text: draft, selection }),
    replaceText(value, range) {
      selection = range;
      preview.change(value, next => { draft = next; });
    },
  };
  const preview = createPreview({
    on,
    subscribeConnectionStatus: listener => on("connection", listener),
    async startDictationStream() {},
    cancelDictationStream() {},
    async finishDictationStream(id, seq) { return { text: "find files today", dictationId: id }; },
  }, { current: editor });
  const dispose = preview.mount();
  preview.setInline(true);
  const client = preview.scoped;
  client.startDictationStream("a");
  return {
    client, events, dispose, setInline: preview.setInline,
    partial(text, dictationId = "a") {
      events.emit("dictation_stream_partial", { payload: { dictationId, text } });
    },
    edit(value, caret) { editor.replaceText(value, { start: caret, end: caret }); },
    read: editor.getInputSnapshot,
    async finish() {
      const { text } = await client.finishDictationStream("a", 4);
      // Paseo appends to the draft then passes that same payload to Send or Queue.
      const appended = draft + (draft && !/\s$/.test(draft) ? " " : "") + text;
      editor.replaceText(appended, { start: appended.length, end: appended.length });
      return preview.submit({ text: appended }).text;
    },
  };
}

test("speech follows edits and cursor moves during one recording", () => {
  const r = record("Please");
  r.partial("fine");
  r.partial("find files");
  assert.equal(r.read().text, "Please find files");
  r.edit("Please find logs", 16);
  r.partial("find files now");
  assert.equal(r.read().text, "Please find logs now");
  r.edit("Please find logs", 6);
  r.partial("find files now quickly");
  assert.equal(r.read().text, "Please quickly find logs");
  assert.equal(r.read().selection.start, 14);
});

test("final recognition revises only the speech after a manual correction", async () => {
  const r = record();
  r.partial("find files");
  r.edit("find logs", 9);
  r.partial("find files tonight");
  assert.equal(await r.finish(), "find logs today");
  assert.equal(r.read().text, "find logs today");
});

test("a read-only interval pauses writes without forgetting a correction", async () => {
  const r = record();
  r.partial("find files");
  r.edit("find logs", 9);
  r.setInline("paused");
  r.partial("find files tonight");
  assert.equal(r.read().text, "find logs");
  r.setInline(true);
  assert.equal(await r.finish(), "find logs today");
});

test("selection replacement, other recordings, cancel and cleanup", () => {
  const r = record("use this please", 4, 8);
  r.partial("that");
  r.partial("ignore", "other");
  assert.equal(r.read().text, "use that please");
  r.client.cancelDictationStream("a");
  r.partial("late");
  assert.equal(r.read().text, "use this please");
  r.dispose();
  assert.deepEqual(r.events.eventNames(), []);
});

test("matching the selection advances the caret, and moving it settles speech", () => {
  const r = record("use that please", 4, 8);
  r.partial("that");
  r.partial("that now");
  assert.equal(r.read().text, "use that now please");
  r.edit(r.read().text, 0);
  r.client.cancelDictationStream("a");
  assert.equal(r.read().text, "use that now please");
  assert.equal(r.read().selection.start, 0);
});

test("disconnect ignores late words and unload restores the selection", () => {
  const r = record("use this please", 4, 8);
  r.partial("that");
  r.events.emit("connection", { status: "disconnected" });
  r.partial("too late");
  assert.equal(r.read().text, "use that please");
  r.dispose();
  assert.deepEqual(r.read(), { text: "use this please", selection: { start: 4, end: 8 } });
});

test("replay keeps corrections, a retraction removes new words, idle starts fresh", () => {
  const r = record();
  r.partial("find files");
  r.edit("find logs", 9);
  r.partial("find files now");
  r.events.emit("connection", { status: "disconnected" });
  r.client.startDictationStream("replay");
  r.partial("find files now", "replay");
  assert.equal(r.read().text, "find logs now");
  r.partial(" ", "replay");
  assert.equal(r.read().text, "find logs");
  r.setInline(false);
  r.setInline(true);
  r.client.startDictationStream("new");
  r.partial("hello", "new");
  assert.equal(r.read().text, "find logs hello");
});
