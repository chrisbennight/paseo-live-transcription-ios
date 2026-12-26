import * as React from "react";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { Platform, Text, useWindowDimensions } from "react-native";
import { createPreview } from "./client/preview";

export default function contribute(plugin: PluginClientContext) {
  if (Platform.OS !== "ios") return;

  // Metro exposes the host runtime through the default export of its namespace.
  const module = require("react/jsx-runtime");
  const runtime = module.default ?? module;
  const original = runtime.jsx;
  if (typeof original !== "function" || !Object.getOwnPropertyDescriptor(runtime, "jsx")?.writable) return;

  const disposers = new Set<() => void>();
  const inputs = new WeakMap<object, ReturnType<typeof createPreview> & { chat: string }>();
  let enabled = true;

  function Preview({ preview }: { preview: ReturnType<typeof createPreview> }) {
    const [text, setText] = React.useState("");
    const { width } = useWindowDimensions();

    React.useLayoutEffect(() => {
      if (!enabled) return;
      const dispose = preview.mount(setText);
      disposers.add(dispose);
      return () => {
        if (disposers.delete(dispose)) dispose();
      };
    }, [preview]);

    if (!text) return null;
    return <Text numberOfLines={width < 600 ? 3 : 6} ellipsizeMode="head"
      style={{ position: "absolute", bottom: "100%", left: 0, right: 0,
        padding: 10, color: "white", backgroundColor: "#263543" }}>{text}</Text>;
  }

  function jsx(type: any, props: any, key: any) {
    const client = props?.client;
    if (enabled && client && props.ref && typeof props.ref === "object" &&
        props.voiceAgentId && props.voiceServerId &&
        "editingSession" in props && "isReadyForDictation" in props &&
        ["startDictationStream", "finishDictationStream", "cancelDictationStream", "on",
          "subscribeConnectionStatus"].every(name => typeof client[name] === "function") &&
        plugin.composers({ agentId: props.voiceAgentId }).length) {
      let preview = inputs.get(props.ref);
      if (preview?.client !== client || preview.chat !== props.voiceAgentId) {
        preview = { ...createPreview(client), chat: props.voiceAgentId };
        inputs.set(props.ref, preview);
      }
      // An unkeyed fragment keeps the input in its original React slot across unload.
      const input = original(type, { ...props, client: preview.scoped }, key);
      return <>{input}<Preview preview={preview} /></>;
    }
    return original(type, props, key);
  }

  runtime.jsx = jsx;
  return () => {
    enabled = false;
    if (runtime.jsx === jsx) runtime.jsx = original;
    for (const dispose of disposers) dispose();
    disposers.clear();
  };
}
