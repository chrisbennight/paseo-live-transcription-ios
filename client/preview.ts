// The daemon connection is shared. Only a start through this composer owns a preview.
export function createPreview(client: any, show: (text: string) => void) {
  let active: string | undefined;
  let enabled = false;

  function clear() {
    active = undefined;
    show("");
  }

  const scoped = new Proxy(client, {
    get(target, key) {
      const method = target[key];
      if (typeof method !== "function") return method;
      if (key === "startDictationStream") {
        return (id: string, format: string) => {
          const started = target.startDictationStream(id, format);
          if (enabled) {
            clear();
            active = id;
            started.catch(() => {
              if (active === id) clear();
            });
          }
          return started;
        };
      }
      if (key === "finishDictationStream" || key === "cancelDictationStream") {
        return (id: string, ...args: unknown[]) => {
          if (active === id) clear();
          return method.call(target, id, ...args);
        };
      }
      return method.bind(target);
    },
  });

  function mount() {
    const off = client.on("dictation_stream_partial", ({ payload }: any) => {
      if (active && payload.dictationId === active) show(payload.text);
    });
    const disconnect = client.subscribeConnectionStatus(({ status }: any) => {
      if (status !== "connected") clear();
    });
    enabled = true;
    return () => {
      enabled = false;
      off();
      disconnect();
      clear();
    };
  }

  return { scoped, mount };
}
