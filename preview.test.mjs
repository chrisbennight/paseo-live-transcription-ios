import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createPreview } from "./client/preview.ts";
import { connect } from "./client/direct.ts";
import { ownsInput } from "./client/owner.ts";
import { openSession } from "./server/session.ts";

function record(text = "", start = text.length, end = start, open) {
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
    subscribeRawMessages: listener => on("raw", listener),
    sendDictationStreamChunk() { events.emit("native"); },
    subscribeConnectionStatus: listener => on("connection", listener),
    async startDictationStream() {},
    cancelDictationStream() {},
    async finishDictationStream(id, seq) { return { text: "find files today", dictationId: id }; },
  }, { current: editor }, open);
  const dispose = preview.mount();
  preview.setInline(true);
  const client = preview.scoped;
  const ready = client.startDictationStream("a", "audio/pcm;rate=16000;bits=16");
  return {
    client, ready, events, dispose, setInline: preview.setInline,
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

const snapshot = "speech_to_speech.input_audio_transcription.snapshot";

function replay(configured = true) {
  const sent = [];
  let failures = 0;
  const socket = {
    readyState: 1,
    send: data => sent.push(JSON.parse(data)),
    close() { this.readyState = 3; },
  };
  const receive = event => socket.onmessage({ data: JSON.stringify(event) });
  let session;
  const host = {
    listen(event) {
      session = openSession(socket, () => event({ stream: configured ? "test" : null }),
        text => event({ text }), () => event({ failed: true }));
      return Object.assign(session.close, { ready: Promise.resolve() });
    },
    write(stream, chunks) { return session.write(chunks); },
    report() { failures++; },
  };
  const r = record("Please", 6, 6, (partial, notify) => connect(host, partial, notify));
  receive({ type: "session.created" });
  receive({ type: "session.updated", session: sent[0].session });
  return { ...r, socket, sent, receive, failures: () => failures };
}

test("direct dictation forwards PCM, revises the preview and sends the edited final once", async () => {
  const r = replay();
  await r.ready;
  const config = r.sent[0].session;
  assert.deepEqual(config.extensions, [snapshot]);
  assert.equal(config.audio.input.format.rate, 24000);
  const acks = [];
  r.client.subscribeRawMessages(message => acks.push(message.payload.ackSeq));
  for (let i = 0; i < 5; i++) r.client.sendDictationStreamChunk("a", i, Buffer.alloc(642).toString("base64"));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(acks, [0, 4]);
  assert.equal(r.sent.slice(1).reduce((sum, m) => sum + Buffer.from(m.audio, "base64").length, 0), 4816);
  const partial = transcript => r.receive({ type: snapshot, transcript });
  partial("turn the light");
  r.receive({ type: "conversation.item.input_audio_transcription.delta", delta: "turn the" });
  assert.equal(r.read().text, "Please turn the light");
  partial("turn the lights");
  assert.equal(r.read().text, "Please turn the lights");
  r.edit("Please turn the lamps", 6);
  partial("turn the lights now");
  assert.equal(r.read().text, "Please now turn the lamps");
  const final = r.finish();
  assert.equal(r.sent.at(-1).type, "input_audio_buffer.commit");
  r.receive({ type: "conversation.item.input_audio_transcription.completed", transcript: "turn the lights quickly" });
  assert.equal(await final, "Please quickly turn the lamps");
  assert.equal(r.socket.readyState, 3);
  r.dispose();
});

test("stream failure is visible, keeps the draft and never sends audio to the native provider", async () => {
  const r = replay();
  await r.ready;
  r.events.on("native", () => assert.fail("unexpected fallback"));
  r.receive({ type: snapshot, transcript: "turn the lights" });
  r.socket.onclose();
  r.client.sendDictationStreamChunk("a", 0, "AAAA");
  await assert.rejects(r.finish(), /interrupted/);
  assert.equal(r.read().text, "Please turn the lights");
  assert.equal(r.failures(), 1);
  r.setInline(false);
  r.dispose();
  assert.equal(r.read().text, "Please turn the lights");
});

test("cancel closes the direct socket and an unconfigured host uses native dictation", async () => {
  const r = replay();
  await r.ready;
  r.receive({ type: snapshot, transcript: "turn the lights" });
  r.client.cancelDictationStream("a");
  assert.equal(r.socket.readyState, 3);
  assert.equal(r.read().text, "Please");
  r.dispose();
  const native = replay(false);
  await native.ready;
  let used = false;
  native.events.on("native", () => { used = true; });
  native.client.sendDictationStreamChunk("a", 0, "AAAA");
  assert.equal(used, true);
  assert.equal(await native.finish(), "Please find files today");
  native.dispose();
});

test("an empty completion retracts the provisional text before Paseo decides whether to send", async () => {
  const r = replay();
  await r.ready;
  r.receive({ type: snapshot, transcript: "a false start" });
  const final = r.client.finishDictationStream("a", -1);
  r.receive({ type: "conversation.item.input_audio_transcription.completed", transcript: "" });
  assert.equal((await final).text, "");
  assert.equal(r.read().text, "Please");
  r.dispose();
});

test("a temporary word merge does not change how much speech the next revision skips", async () => {
  const r = replay();
  await r.ready;
  r.receive({ type: snapshot, transcript: "some time" });
  r.edit("Please some time", 6);
  r.receive({ type: snapshot, transcript: "sometime tomorrow" });
  assert.equal(r.read().text, "Please tomorrow some time");
  r.receive({ type: snapshot, transcript: "some times tomorrow" });
  assert.equal(r.read().text, "Please tomorrow some time");
  const final = r.finish();
  r.receive({ type: "conversation.item.input_audio_transcription.completed", transcript: "some time tomorrow" });
  assert.equal(await final, "Please tomorrow some time");
  r.dispose();
});

test("losing the Paseo connection before the subscription closes keeps the draft", async () => {
  const r = replay();
  await r.ready;
  r.receive({ type: snapshot, transcript: "turn the lights" });
  r.events.emit("connection", { status: "disconnected" });
  r.socket.onclose();
  r.setInline(false);
  r.dispose();
  assert.equal(r.read().text, "Please turn the lights");
});

test("standard transcription retries without extensions, joins deltas and accepts a revised final", async () => {
  const sent = [];
  const socket = { readyState: 1, send: data => sent.push(JSON.parse(data)), close() {} };
  const previews = [];
  const receive = event => socket.onmessage({ data: JSON.stringify(event) });
  const session = openSession(socket, () => {}, text => previews.push(text), assert.fail, "asr");
  receive({ type: "session.created" });
  receive({ type: "error", error: { code: "unknown_parameter" } });
  assert.deepEqual(sent.map(m => m.type), ["session.update", "session.update"]);
  assert.equal(sent[1].session.extensions, undefined);
  assert.equal(sent[1].session.audio.input.transcription.model, "asr");
  receive({ type: "session.updated", session: sent[1].session });
  for (const delta of ["hello", " there"]) receive({ type: "conversation.item.input_audio_transcription.delta", delta });
  assert.deepEqual(previews, ["hello", "hello there"]);
  const final = session.write([]);
  receive({ type: "conversation.item.input_audio_transcription.completed", transcript: "Hello there!" });
  assert.equal(await final, "Hello there!");
});

test("a different acknowledged model stops the session before audio", () => {
  const socket = { send() {}, close() {} };
  let reason;
  openSession(socket, assert.fail, assert.fail, error => { reason = error; }, "asr");
  socket.onmessage({ data: JSON.stringify({ type: "session.created" }) });
  const input = { transcription: { model: "other" } };
  socket.onmessage({ data: JSON.stringify({ type: "session.updated", session: {
    type: "transcription", audio: { input },
  } }) });
  assert.match(reason, /different transcription model/);
});

test("Paseo 0.23's shared mic waits for every direct chunk and releases the client", async () => {
  const client = {
    on: () => () => {}, subscribeConnectionStatus: () => () => {},
    subscribeRawMessages: () => () => {},
    startDictationStream: assert.fail, sendDictationStreamChunk: assert.fail,
    finishDictationStream: assert.fail, cancelDictationStream: assert.fail,
  };
  const original = { ...client };
  const writes = [];
  let release;
  const first = new Promise(resolve => { release = resolve; });
  const preview = createPreview(client, { current: null }, (partial, notify) => connect({
    listen(event) {
      queueMicrotask(() => event({ stream: "cohere" }));
      return Object.assign(() => {}, { ready: Promise.resolve() });
    },
    async write(stream, chunks) {
      assert.equal(stream, "cohere");
      writes.push(chunks);
      if (writes.length === 1) await first;
      return chunks.length ? null : "all done";
    },
    report: assert.fail,
  }, partial, notify));

  const pending = createPreview(client, { current: null });
  const unload = pending.mount();
  const late = pending.press(() => client.subscribeRawMessages(() => {}));
  unload();
  assert.deepEqual(client, original);

  const off = preview.press(() => client.subscribeRawMessages(() => {}));
  late();
  await client.startDictationStream("recording", "audio/pcm;rate=16000;bits=16");
  client.sendDictationStreamChunk("recording", 0, "first");
  client.sendDictationStreamChunk("recording", 1, "last");
  const result = client.finishDictationStream("recording", 1);
  assert.deepEqual(writes, [["first"]]);
  release();
  assert.equal((await result).text, "all done");
  assert.deepEqual(writes, [["first"], ["last"], []]);
  off();
  assert.deepEqual(client, original);
});

test("the New workspace box belongs to its selected host, and a chat to the host with its agent", () => {
  const plugin = { composers: ({ agentId }) => agentId === "agent" ? [{}] : [] };
  const owns = (voiceAgentId, voiceServerId, host) => ownsInput(plugin, host, { voiceAgentId, voiceServerId });
  for (const draft of ["new-workspace", "new-workspace:draft:fork"]) {
    assert.equal(owns(draft, "home", "home"), true);
    assert.equal(owns(draft, "work", "home"), false);
    assert.equal(owns(draft, "home", undefined), false);
  }
  assert.equal(owns("agent", "home", undefined), true);
  assert.equal(owns("elsewhere", "home", "home"), false);
});

function longRecording() {
  const sent = [];
  const previews = [];
  const socket = { readyState: 1, send: data => sent.push(JSON.parse(data)), close() { this.readyState = 3; } };
  const session = openSession(socket, () => {}, text => previews.push(text), assert.fail);
  const receive = event => socket.onmessage({ data: JSON.stringify(event) });
  receive({ type: "session.created" });
  receive({ type: "session.updated", session: sent[0].session });
  const second = level => Buffer.from(new Int16Array(16000).fill(level).buffer).toString("base64");
  const text = (kind, item_id, transcript) => receive({ item_id, transcript,
    type: kind === "snapshot" ? snapshot : "conversation.item.input_audio_transcription.completed" });
  return { socket, previews, session, text, receive,
    commits: () => sent.filter(m => m.type === "input_audio_buffer.commit").length,
    async speak(seconds, level = 4000) { for (let i = 0; i < seconds; i++) await session.write([second(level)]); } };
}

test("a long recording continues in segments split at a pause", async () => {
  const r = longRecording();
  await r.speak(50);
  await r.speak(1, 10);
  assert.equal(r.commits(), 0);
  r.text("snapshot", "one", "first part");
  await r.speak(15);
  assert.equal(r.commits(), 0);
  await r.speak(1, 10);
  assert.equal(r.commits(), 1);
  // Words keep arriving while the first segment is still being finished.
  await r.speak(5);
  r.text("completed", "one", "First part.");
  r.text("snapshot", "two", "second");
  assert.deepEqual(r.previews, ["first part", "First part.", "First part. second"]);
  const final = r.session.write([]);
  assert.equal(r.commits(), 2);
  r.text("completed", "two", "Second part.");
  assert.equal(await final, "First part. Second part.");
  assert.equal(r.socket.readyState, 3);
});

test("speech without a pause still splits before the limit, and stopping there needs no empty commit", async () => {
  const r = longRecording();
  await r.speak(109);
  assert.equal(r.commits(), 0);
  await r.speak(1);
  assert.equal(r.commits(), 1);
  const final = r.session.write([]);
  assert.equal(r.commits(), 1);
  r.text("completed", "one", "All of it.");
  assert.equal(await final, "All of it.");

  const settled = longRecording();
  await settled.speak(110);
  settled.text("completed", "one", "Done.");
  assert.equal(await settled.session.write([]), "Done.");
});

test("segments keep their spoken order when a later one completes first", async () => {
  const r = longRecording();
  await r.speak(111);
  const final = r.session.write([]);
  for (const item_id of ["one", "two"]) r.receive({ type: "input_audio_buffer.committed", item_id });
  r.text("completed", "two", "Last words.");
  r.text("completed", "one", "First part.");
  assert.equal(await final, "First part. Last words.");
});

test("a final replaces its preview when the server names items late or never", async () => {
  for (const [committed, named] of [[true, true], [false, true], [false, false]]) {
    const r = longRecording();
    const id = name => named ? name : undefined;
    await r.speak(110);
    r.text("snapshot", undefined, "first part");
    if (committed) r.receive({ type: "input_audio_buffer.committed", item_id: "one" });
    r.text("snapshot", undefined, "first parts");
    assert.equal(r.previews.at(-1), "first parts");
    r.text("completed", id("one"), "First part.");
    await r.speak(1);
    r.text("snapshot", undefined, "last words");
    assert.equal(r.previews.at(-1), "First part. last words");
    const final = r.session.write([]);
    if (committed) r.receive({ type: "input_audio_buffer.committed", item_id: "two" });
    r.text("completed", id("two"), "Last words.");
    assert.equal(await final, "First part. Last words.");
  }
});
