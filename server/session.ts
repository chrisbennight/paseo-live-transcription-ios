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

export function openSession(socket: WebSocket, ready: () => void, preview: (text: string) => void,
                            failed: () => void) {
  const convert = resampler();
  let state: "connecting" | "ready" | "finishing" | "closed" = "connecting";
  let complete: ((text: string) => void) | undefined;
  let reject: (() => void) | undefined;
  let timer = setTimeout(fail, 10000);
  function close() {
    if (state === "closed") return;
    state = "closed";
    clearTimeout(timer);
    reject?.();
    socket.close();
  }
  function fail() {
    if (state === "closed") return;
    close();
    failed();
  }
  socket.onclose = socket.onerror = fail;
  socket.onmessage = ({ data }) => {
    if (state === "closed") return;
    let event;
    try { event = JSON.parse(data); } catch { return fail(); }
    switch (event?.type) {
      case "session.created":
        socket.send(JSON.stringify({ type: "session.update", session: {
          type: "transcription", extensions: [snapshot],
          audio: { input: { format: { type: "audio/pcm", rate: 24000 }, turn_detection: null } },
        } }));
        break;
      case "session.updated":
        if (!event.session?.extensions?.includes(snapshot)) return fail();
        clearTimeout(timer);
        state = "ready";
        ready();
        break;
      case snapshot:
        if (typeof event.transcript !== "string") return fail();
        preview(event.transcript);
        break;
      case "conversation.item.input_audio_transcription.completed":
        if (!complete || typeof event.transcript !== "string") return fail();
        complete(event.transcript);
        reject = undefined;
        close();
        break;
      case "conversation.item.input_audio_transcription.failed":
      case "error":
        fail();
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
