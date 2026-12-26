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
  let enabled = true;

  function Preview({ input: Input, ...props }: any) {
    const [text, setText] = React.useState("");
    const { width } = useWindowDimensions();
    const preview = React.useMemo(() => createPreview(props.client, setText),
      [props.client, props.voiceServerId, props.voiceAgentId]);

    React.useLayoutEffect(() => {
      if (!enabled) return;
      const dispose = preview.mount();
      disposers.add(dispose);
      return () => {
        if (disposers.delete(dispose)) dispose();
      };
    }, [preview]);

    // React 19 passes the original ref in props. Avoid calling the JSX hook recursively.
    return <>
      {text ? <Text numberOfLines={width < 600 ? 3 : 6} ellipsizeMode="head"
        style={{ padding: 10, color: "white", backgroundColor: "#263543" }}>{text}</Text> : null}
      {React.createElement(Input, { ...props, client: preview.scoped })}
    </>;
  }

  function jsx(type: any, props: any, key: any) {
    const client = props?.client;
    if (enabled && client && props.voiceAgentId && props.voiceServerId &&
        "editingSession" in props && "isReadyForDictation" in props &&
        ["startDictationStream", "finishDictationStream", "cancelDictationStream", "on",
          "subscribeConnectionStatus"].every(name => typeof client[name] === "function") &&
        plugin.composers({ agentId: props.voiceAgentId }).length) {
      return original(Preview, { ...props, input: type }, key);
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
