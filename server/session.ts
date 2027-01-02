const snapshot = "speech_to_speech.input_audio_transcription.snapshot";

// Paseo sends 16 kHz mono PCM16. Interpolate at 24 kHz across chunk boundaries.
function resampler() {
  let previous: number | undefined;
  let phase = 0;
  return (chunk: string) => {
    const input = Buffer.from(chunk, "base64");
    if (!input.length || input.length % 2) throw new Error("Invalid PCM16");
    const output = Buffer.allocUnsafe(Math.ceil(input.length * 0.75) * 2);
    let offset = 0;
    for (let i = 0; i < input.length; i += 2) {
      const sample = input.readInt16LE(i);
      previous ??= sample;
      while (phase < 3) {
        offset = output.writeInt16LE(Math.round(previous + (sample - previous) * phase / 3), offset);
        phase += 2;
      }
      phase -= 3;
      previous = sample;
    }
    return output.toString("base64", 0, offset);
  };
}

// Servers limit how much audio one commit can hold (ours allows 120 seconds).
// Commit long recordings in segments on the same socket. Prefer a pause after
// 60 seconds so no word is cut, and never wait beyond 110. Live text waits
// while the server finishes a segment, so shorter segments mean shorter waits.
const SECOND = 32000; // Bytes of Paseo's 16 kHz mono PCM16.
const PAUSE = 0.5 * SECOND;
function segmenter() {
  let bytes = 0;
  let total = 0;
  let quiet = 0;
  return {
    get bytes() { return bytes; },
    reset() { bytes = total = quiet = 0; },
    // True when the segment should end after this chunk.
    add(chunk: string) {
      const input = Buffer.from(chunk, "base64");
      let level = 0;
      for (let i = 0; i + 1 < input.length; i += 2) level += Math.abs(input.readInt16LE(i));
      bytes += input.length;
      total += level;
      // Compare with this recording's own loudness, since microphones differ.
      quiet = level / input.length <= 0.2 * total / bytes ? quiet + input.length : 0;
      return bytes >= 110 * SECOND || (bytes >= 60 * SECOND && quiet >= PAUSE);
    },
  };
}

export function openSession(socket: WebSocket, ready: (capability: string) => void, preview: (text: string) => void,
                            failed: (reason: string) => void, model = "") {
  let snapshots = false;
  let requesting = false;
  // Text by server item, in spoken order. Each commit completes one item.
  const items = new Map<string, string>();
  const segment = segmenter();
  let commits = 0;
  let completed = 0;
  // Previews may not name their item. They belong to the oldest committed item
  // still being finished, or else to the audio not committed yet (LIVE), whose
  // text moves once the server names it. Either way the final replaces it.
  const LIVE = "";
  const unfinished = new Set<string>();
  const previewed = (event: any): string => event.item_id ?? [...unfinished][0] ?? LIVE;
  function claim(id: string) {
    if (items.has(id)) return;
    items.set(id, items.get(LIVE) ?? "");
    items.delete(LIVE);
  }
  const transcript = () => [...items.values()].map(text => text.trim()).filter(Boolean).join(" ");
  function commit() {
    commits++;
    segment.reset();
    socket.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
  }
  function configure(extended: boolean) {
    requesting = extended;
    socket.send(JSON.stringify({ type: "session.update", session: {
      type: "transcription", extensions: extended ? [snapshot] : undefined,
      audio: { input: {
        format: { type: "audio/pcm", rate: 24000 }, turn_detection: null,
        transcription: model ? { model } : undefined,
      } },
    } }));
  }
  const convert = resampler();
  let state: "connecting" | "ready" | "finishing" | "closed" = "connecting";
  let complete: ((text: string) => void) | undefined;
  let reject: (() => void) | undefined;
  let timer = setTimeout(() => fail("Timed out waiting for a transcription session."), 10000);
  function close() {
    if (state === "closed") return;
    state = "closed";
    clearTimeout(timer);
    reject?.();
    socket.close();
  }
  function fail(reason = "Incompatible transcription protocol.") {
    if (state === "closed") return;
    close();
    failed(reason);
  }
  socket.onclose = socket.onerror = () =>
    fail("Cannot connect. Check the URL, TLS certificate and host API key.");
  socket.onmessage = ({ data }) => {
    if (state === "closed") return;
    let event;
    try { event = JSON.parse(data); } catch { return fail(); }
    switch (event?.type) {
      case "session.created":
        configure(true);
        break;
      case "session.updated":
        if (state !== "connecting" || event.session?.type !== "transcription") return fail();
        const input = event.session.audio?.input;
        if (model && input?.transcription?.model != null && input.transcription.model !== model)
          return fail("The server selected a different transcription model.");
        if (input?.turn_detection != null || (input?.format != null &&
            (input.format.type !== "audio/pcm" || input.format.rate !== 24000)))
          return fail("The server must accept 24 kHz PCM and manual commit.");
        snapshots = Array.isArray(event.session.extensions) && event.session.extensions.includes(snapshot);
        clearTimeout(timer);
        state = "ready";
        ready(snapshots ? "Connected. Revisable previews supported." :
          "Connected. Incremental or final-only text depends on the server.");
        break;
      case snapshot:
        if (!snapshots) break;
        if (typeof event.transcript !== "string") return fail();
        items.set(previewed(event), event.transcript);
        preview(transcript());
        break;
      case "conversation.item.input_audio_transcription.delta":
        if (snapshots) break;
        if (typeof event.delta !== "string") return fail();
        const current = previewed(event);
        items.set(current, (items.get(current) ?? "") + event.delta);
        preview(transcript());
        break;
      case "input_audio_buffer.committed":
        // Items are committed in order but can complete out of order. Hold
        // this one's place, and keep any preview it already has.
        if (event.item_id) {
          claim(event.item_id);
          unfinished.add(event.item_id);
        }
        break;
      case "conversation.item.input_audio_transcription.completed":
        if (completed === commits || typeof event.transcript !== "string") return fail();
        const finished = event.item_id ?? `segment ${completed}`;
        claim(finished);
        items.set(finished, event.transcript);
        unfinished.delete(finished);
        completed++;
        if (!complete || completed < commits) {
          preview(transcript());
          break;
        }
        complete(transcript());
        reject = undefined;
        close();
        break;
      case "conversation.item.input_audio_transcription.failed":
      case "error":
        if (/auth|api_key|unauthorized|forbidden/i.test(event.error?.code ?? event.error?.type))
          return fail("Authentication failed. Check the host API key.");
        // A standard server can reject the optional extension. Retry only
        // the session update on this same socket, before sending any audio.
        if (state === "connecting" && requesting) return configure(false);
        fail("Session rejected. Check the protocol and model.");
    }
  };

  return {
    close,
    async write(chunks: string[]) {
      if (state !== "ready" || socket.readyState !== 1) throw new Error("Dictation unavailable");
      if (chunks.length) {
        for (const chunk of chunks) {
          socket.send(JSON.stringify({ type: "input_audio_buffer.append", audio: convert(chunk) }));
          if (segment.add(chunk)) commit();
        }
        return null;
      }
      state = "finishing";
      timer = setTimeout(fail, 15000);
      return new Promise<string>((resolve, fail) => {
        complete = resolve;
        reject = () => fail(new Error("Dictation interrupted"));
        // Servers reject a commit under 100 ms. Right after a segment ends
        // there may be nothing more to transcribe.
        if (!commits || segment.bytes >= 0.1 * SECOND) commit();
        else if (completed === commits) {
          resolve(transcript());
          reject = undefined;
          close();
        }
      });
    },
  };
}
