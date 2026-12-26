// The daemon connection is shared. Only a start through this composer owns a preview.
export function createPreview(client: any) {
  let active: string | undefined;
  let show: ((text: string) => void) | undefined;

  function clear() {
    active = undefined;
    show?.("");
  }

  const scoped = new Proxy(client, {
    get(target, key) {
      const method = target[key];
      if (typeof method !== "function") return method;
      if (key === "startDictationStream") {
        return (id: string, format: string) => {
          const started = target.startDictationStream(id, format);
          if (show) {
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

  function mount(update: (text: string) => void) {
    const off = client.on("dictation_stream_partial", ({ payload }: any) => {
      if (active && payload.dictationId === active) update(payload.text);
    });
    const disconnect = client.subscribeConnectionStatus(({ status }: any) => {
      if (status !== "connected") clear();
    });
    show = update;
    return () => {
      off();
      disconnect();
      clear();
      show = undefined;
    };
  }

  return { client, scoped, mount };
}
