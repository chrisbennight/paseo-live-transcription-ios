type Event = { stream: string | null } | { text: string } | { failed: true };
type Host = {
  listen(event: (value: Event) => void, closed: () => void): (() => void) & { ready: Promise<void> };
  write(stream: string, chunks: string[]): Promise<string | null>;
  report(): void;
};

export function connect(host: Host, partial: (text: string) => void,
                        notify: (seq?: number) => void) {
  let stream: string | undefined;
  let closed = false;
  let start!: (direct: boolean) => void;
  let reject!: (error: Error) => void;
  const ready = new Promise<boolean>((resolve, fail) => { start = resolve; reject = fail; });
  const queue: string[] = [];
  let acknowledged = -1;
  let next = 0;
  let writing: Promise<void> | undefined;
  const subscription = host.listen(event => {
    if (closed) return;
    if ("failed" in event) return fail();
    if ("text" in event) return partial(event.text);
    if (stream) return fail();
    stream = event.stream ?? undefined;
    if (stream && queue.length) writing = flush(stream);
    start(!!stream);
    if (!stream) close();
  }, fail);
  subscription.ready.catch(fail);

  function close() {
    if (closed) return;
    closed = true;
    reject(new Error("Dictation interrupted"));
    subscription();
  }
  function fail() {
    if (closed) return;
    close();
    notify();
    host.report();
  }
  // Acknowledge only audio forwarded by the host. Combine chunks already
  // waiting for a reply, so a slow round trip doesn't add a delay per chunk.
  async function flush(stream: string) {
    try {
      while (!closed && queue.length) {
        const batch = queue.splice(0, 32);
        await host.write(stream, batch);
        if (!closed) notify(acknowledged += batch.length);
      }
    } catch { fail(); }
    finally { writing = undefined; }
  }
  return {
    ready, close,
    append(seq: number, chunk: string) {
      if (closed) return;
      if (seq !== next++) return fail();
      queue.push(chunk);
      if (stream && !writing) writing = flush(stream);
    },
    async finish() {
      // 0.23 can finish before the last queued write is acknowledged.
      if (writing) await writing;
      if (closed || !stream) throw new Error("Dictation interrupted");
      try {
        const text = await host.write(stream, []);
        if (closed || text === null) throw new Error("Dictation interrupted");
        return text;
      } catch (error) {
        fail();
        throw error;
      } finally { close(); }
    },
  };
}
