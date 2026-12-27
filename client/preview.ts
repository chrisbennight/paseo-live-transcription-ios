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

export function createPreview(client: any, ref: { current: Editor | null }) {
  let active: string | undefined;
  let disconnected = false;
  let base: Snapshot | undefined;
  let shown: Snapshot | undefined;
  let heard = "";
  let fixedWords = 0;
  let inline: boolean | "paused" = false;
  let pending: { appended: string; desired: Snapshot } | undefined;
  let sending: typeof pending;

  function reset() {
    active = base = shown = pending = sending = undefined;
    heard = "";
    fixedWords = 0;
  }

  function update(text: string, final = false) {
    const editor = ref.current;
    if (!editor || !active) return;
    const current = editor.getInputSnapshot();
    // A correction or caret move fixes the earlier words. Only new speech
    // belongs at this selection, even if the recognizer revises the prefix.
    if (!matches(current, shown)) {
      base = current;
      fixedWords = Math.max(fixedWords, heard ? heard.split(/\s+/).length : 0);
    }
    if (!base) return;
    heard = text.trim();
    const words = fixedWords ? heard.split(/\s+/).slice(fixedWords).join(" ") : heard;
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
    const restore = base;
    const unchanged = editor && matches(editor.getInputSnapshot(), shown);
    reset();
    if (unchanged && restore) editor?.replaceText(restore.text, restore.selection);
  }

  const scoped = new Proxy(client, {
    get(target, key) {
      const method = target[key];
      if (typeof method !== "function") return method;
      // Reconnect replays the same audio from zero under a fresh stream ID.
      if (key === "startDictationStream") return (id: string, format: string) => {
        disconnected = false;
        active = id;
        return target.startDictationStream(id, format);
      };
      if (key === "cancelDictationStream") return (id: string) => {
        if (active === id) cancel();
        return target.cancelDictationStream(id);
      };
      if (key === "finishDictationStream") return async (id: string, seq: number) => {
        const result = await target.finishDictationStream(id, seq);
        if (inline && active === id) {
          const text = result.text.trim() || heard;
          if (text) update(text, true);
          active = undefined;
        }
        return result;
      };
      return method.bind(target);
    },
  });

  return {
    client, scoped, cancel,
    setInline(value: boolean | "paused") {
      if (value === "paused" && !inline) return;
      inline = value;
      if (!value) cancel();
    },
    mount() {
      const off = client.on("dictation_stream_partial", ({ payload }: any) => {
        if (inline === true && !disconnected && active && payload.dictationId === active) update(payload.text);
      });
      const disconnect = client.subscribeConnectionStatus(({ status }: any) => {
        if (status !== "connected") disconnected = true;
      });
      return () => {
        inline = false;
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
