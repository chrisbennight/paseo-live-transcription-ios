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

export function openSession(socket: WebSocket, ready: (capability: string) => void, preview: (text: string) => void,
                            failed: (reason: string) => void, model = "") {
  let snapshots = false;
  let requesting = false;
  let incremental = "";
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
        preview(event.transcript);
        break;
      case "conversation.item.input_audio_transcription.delta":
        if (snapshots) break;
        if (typeof event.delta !== "string") return fail();
        incremental += event.delta;
        preview(incremental);
        break;
      case "conversation.item.input_audio_transcription.completed":
        if (!complete || typeof event.transcript !== "string") return fail();
        complete(event.transcript);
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
        }
        return null;
      }
      state = "finishing";
      timer = setTimeout(fail, 15000);
      return new Promise<string>((resolve, fail) => {
        complete = resolve;
        reject = () => fail(new Error("Dictation interrupted"));
        socket.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
      });
    },
  };
}
