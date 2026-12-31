import type { connect } from "./direct";

type Snapshot = { text: string; selection: { start: number; end: number } };
type Editor = {
  getInputSnapshot(): Snapshot;
  replaceText(text: string, selection: Snapshot["selection"]): void;
};

function matches(current: Snapshot, prior?: Snapshot) {
  return current.text === prior?.text && current.selection.start === prior.selection.start &&
    current.selection.end === prior.selection.end;
}

function insert(base: Snapshot, words: string): Snapshot {
  if (!words) return base;
  const before = base.text.slice(0, base.selection.start);
  const after = base.text.slice(base.selection.end);
  const left = before && !/\s$/.test(before) && !/^[.,!?;:]/.test(words) ? " " : "";
  const right = after && !/^[\s.,!?;:]/.test(after) ? " " : "";
  const start = before.length + left.length + words.length;
  return { text: before + left + words + right + after, selection: { start, end: start } };
}

const recordingClients = new WeakSet<object>();

export function createPreview(client: any, ref: { current: Editor | null },
                              open?: (partial: (text: string) => void, notify: (seq?: number) => void, replay: boolean) => ReturnType<typeof connect>) {
  let direct: ReturnType<typeof connect> | undefined;
  const listeners = new Set<(event: any) => void>();
  let active: string | undefined;
  let disconnected = false;
  let interrupted = false;
  let base: Snapshot | undefined;
  let shown: Snapshot | undefined;
  let heard = "";
  let fixedWords = 0;
  let fixedPrefix = "";
  let inline: boolean | "paused" = false;
  let pending: { appended: string; desired: Snapshot } | undefined;
  let sending: typeof pending;

  function reset() {
    direct?.close();
    direct = undefined;
    active = base = shown = pending = sending = undefined;
    heard = "";
    fixedWords = 0;
    fixedPrefix = "";
    interrupted = false;
  }

  function update(text: string, final = false) {
    const editor = ref.current;
    if (!editor || !active) return;
    const current = editor.getInputSnapshot();
    // A correction or caret move fixes the earlier words. Only new speech
    // belongs at this selection, even if the recognizer revises the prefix.
    if (!matches(current, shown)) {
      base = current;
      const words = heard ? heard.split(/\s+/) : [];
      if (words.length >= fixedWords) {
        fixedWords = words.length;
        fixedPrefix = words.join("");
      }
    }
    if (!base) return;
    heard = text.trim();
    const tokens = heard.split(/\s+/);
    // If only spacing changed ("some time" to "sometime"), follow the
    // same letters to a whole-word boundary before inserting new speech.
    let skip = fixedWords;
    if (fixedPrefix) {
      let prefix = "";
      for (let i = 0; i < tokens.length && prefix.length < fixedPrefix.length; i++) {
        prefix += tokens[i];
        if (prefix === fixedPrefix) skip = i + 1;
      }
    }
    const words = skip ? tokens.slice(skip).join(" ") : heard;
    const desired = insert(base, words);
    if (final) {
      // Paseo 0.22 appends the complete transcript before calling onChangeText
      // and (for immediate send) onSubmit. Match only that exact write.
      const gap = current.text && !/\s$/.test(current.text) ? " " : "";
      pending = { appended: current.text + gap + heard, desired };
    } else {
      shown = desired;
      if (!matches(current, desired)) editor.replaceText(desired.text, desired.selection);
    }
  }

  function cancel() {
    const editor = ref.current;
    const restore = interrupted ? undefined : base;
    const unchanged = editor && matches(editor.getInputSnapshot(), shown);
    reset();
    if (unchanged && restore) editor?.replaceText(restore.text, restore.selection);
  }

  // On 0.23 the shared recorder reads its client from the host store. It
  // subscribes during the mic press, before awaiting recording permission.
  // Bind the stream methods for the lifetime of that subscription only.
  const native = new Map<string, Function>();
  let releaseClient: (() => void) | undefined;
  let stopRecording: (() => void) | undefined;
  function press(start: () => unknown) {
    if (recordingClients.has(client)) return;
    const subscribe = client.subscribeRawMessages;
    client.subscribeRawMessages = (listener: any) => {
      client.subscribeRawMessages = subscribe;
      const off = scoped.subscribeRawMessages(listener);
      recordingClients.add(client);
      // Hermes can capture the final loop binding in dynamically loaded plugins.
      // Give each handler its own call scope so they don't all become cancel.
      ["startDictationStream", "sendDictationStreamChunk",
       "finishDictationStream", "cancelDictationStream"].forEach(name => {
        native.set(name, client[name]);
        const handler = scoped[name];
        client[name] = (id: string, ...args: any[]) => {
          if (name === "startDictationStream" && active && direct && !interrupted && !disconnected)
            throw new Error("Another recording is active");
          if (name !== "startDictationStream" && active !== id)
            return native.get(name)!.call(client, id, ...args);
          return handler(id, ...args);
        };
      });
      function release() {
        // Unloading during permission can precede the recorder's unsubscribe.
        if (releaseClient !== release) return;
        releaseClient = undefined;
        for (const [name, method] of native) client[name] = method;
        native.clear();
        recordingClients.delete(client);
      }
      releaseClient = release;
      return () => {
        // Stop before a replacement client can replay through its own provider.
        if (releaseClient === release && active && direct) stopRecording?.();
        release();
        off();
      };
    };
    try {
      return start();
    } finally {
      client.subscribeRawMessages = subscribe;
    }
  }

  const scoped = new Proxy(client, {
    get(target, key) {
      const method = native.get(String(key)) ?? target[key];
      if (typeof method !== "function") return method;
      if (key === "subscribeRawMessages") return (listener: (event: any) => void) => {
        listeners.add(listener);
        const off = target.subscribeRawMessages(listener);
        return () => { listeners.delete(listener); off(); };
      };
      // Reconnect replays the same audio from zero under a fresh stream ID.
      if (key === "startDictationStream") return async (id: string, format: string, options?: unknown) => {
        const replay = active !== undefined;
        disconnected = false;
        active = id;
        direct?.close();
        direct = undefined;
        if (open) {
          const stream = direct = open(text => {
            if (inline === true && !disconnected && active === id) update(text);
          }, seq => {
            if (active !== id) return;
            if (seq === undefined) interrupted = true;
            const message = seq === undefined
              ? { type: "dictation_stream_error", payload: { dictationId: id, error: "Dictation interrupted" } }
              : { type: "dictation_stream_ack", payload: { dictationId: id, ackSeq: seq } };
            for (const listener of listeners) listener(message);
          }, replay);
          const enabled = await stream.ready;
          if (direct !== stream) return;
          if (enabled) {
            if (format !== "audio/pcm;rate=16000;bits=16") {
              stream.close();
              throw new Error("Unsupported dictation format");
            }
            interrupted = false;
            return;
          }
          direct = undefined;
        }
        return method.call(target, id, format, options);
      };
      if (key === "sendDictationStreamChunk") return (id: string, seq: number, chunk: string, format: string) => {
        if (direct && active === id) return direct.append(seq, chunk);
        return method.call(target, id, seq, chunk, format);
      };
      if (key === "cancelDictationStream") return (id: string) => {
        const local = active === id && direct;
        // The shared transport also cancels a failed attempt before replay.
        // Keep the original choice and draft until the composer goes idle.
        if (active === id && native.size) direct?.close();
        else if (active === id) cancel();
        if (local) return;
        return method.call(target, id);
      };
      if (key === "finishDictationStream") return async (id: string, seq: number) => {
        const result = direct && active === id
          ? { text: await direct.finish(), dictationId: id }
          : await method.call(target, id, seq);
        if (inline && active === id) {
          const text = result.text.trim() || (direct ? "" : heard);
          if (text) update(text, true);
          else if (direct && inline === true) update("");
          active = undefined;
        }
        return result;
      };
      return method.bind(target);
    },
  });

  return {
    client, scoped, cancel, press,
    setInline(value: boolean | "paused") {
      if (value === "paused" && !inline) return;
      inline = value;
      if (!value) cancel();
    },
    mount(stop?: () => void) {
      stopRecording = stop;
      const off = client.on("dictation_stream_partial", ({ payload }: any) => {
        if (inline === true && !disconnected && active && payload.dictationId === active) update(payload.text);
      });
      const disconnect = client.subscribeConnectionStatus(({ status }: any) => {
        if (status !== "connected") {
          disconnected = true;
          // Paseo replays on reconnect. Keep the preview if the editor
          // closes before a replacement stream is ready.
          if (direct) {
            interrupted = true;
            direct.close();
          }
        }
      });
      return () => {
        inline = false;
        if (native.size) stopRecording?.();
        releaseClient?.();
        stopRecording = undefined;
        off();
        disconnect();
        cancel();
      };
    },
    change(text: string, commit: (value: string) => void) {
      if (pending && text === pending.appended && ref.current) {
        const result = pending;
        reset();
        ref.current.replaceText(result.desired.text, result.desired.selection);
        sending = result;
        queueMicrotask(() => { sending = undefined; });
      } else {
        commit(text);
      }
    },
    submit(payload: any) {
      return sending && payload.text === sending.appended ? { ...payload, text: sending.desired.text } : payload;
    },
  };
}
