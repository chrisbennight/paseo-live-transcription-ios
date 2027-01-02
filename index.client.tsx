import * as React from "react";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { ActivityIndicator, Alert, Platform, Pressable, Text, View } from "react-native";
import { listen, audio } from "./shared/dictation";
import { installSettings } from "./client/settings";
import { connect } from "./client/direct";
import { createPreview } from "./client/preview";
import { ownsInput } from "./client/owner";

function control(label: string, icon: string, press: () => void, color: string) {
  return <Pressable onPress={press} accessibilityRole="button" accessibilityLabel={label}
    style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: color,
      alignItems: "center", justifyContent: "center" }}>
    <Text style={{ color: "white", fontSize: 21 }}>{icon}</Text>
  </Pressable>;
}

// Keep Paseo's mounted editor and toolbar. Replace just the recording controls.
function recordingProps(props: any) {
  const action = props.overlay?.props.children?.props;
  const field = props.surface?.props.children;
  const row = props.toolbar?.props.children?.[1];
  const left = row?.props.children?.[0];
  const shared = field?.props.editorRef != null;
  if (!action?.showDictationOverlay) {
    const idle = { ...props, attachmentSlot: React.cloneElement(props.attachmentSlot, { inline: false }) };
    const right = row?.props.children?.[1];
    const mic = right?.props.children?.[1];
    if (!shared || mic?.props.isRealtimeVoiceForCurrentAgent || !mic?.props.onVoicePress) return idle;
    const button = React.cloneElement(mic, {
      onVoicePress: () => props.attachmentSlot.props.session.press(mic.props.onVoicePress),
    });
    const buttons = React.cloneElement(right, {}, right.props.children[0], button, right.props.children[2]);
    return { ...idle, toolbar: React.cloneElement(props.toolbar, {}, props.toolbar.props.children[0],
      React.cloneElement(row, {}, left, buttons)) };
  }
  if (field?.props.readOnly) return { ...props,
    attachmentSlot: React.cloneElement(props.attachmentSlot, { inline: "paused" }) };
  // Stop starts processing before the recorder switches to uploading.
  const kind = action.dictationStatus?.kind;
  const finishing = kind === "uploading" || (kind === "recording" && action.isDictationProcessing);
  const recording = shared ? kind === "recording" || kind === "paused"
    : kind === "recording" && action.isDictating;
  if (props.fullscreen || !(recording || finishing) ||
      (!shared && typeof field?.props.textInputRef !== "function") || !React.isValidElement(left) ||
      !action.onCancelRecording || !action.onAcceptRecording || !action.onAcceptAndSendRecording) return props;

  const cancel = () => {
    action.onCancelRecording();
    props.attachmentSlot.props.session.cancel();
  };
  const controls = <View style={{ flexDirection: "row", gap: 6 }}>
    {control("Cancel dictation", "×", cancel, "#65656b")}
    {finishing ? <ActivityIndicator accessibilityLabel="Finishing dictation" style={{ width: 86 }} /> : <>
      {control("Stop and edit", "■", action.onAcceptRecording, "#bf3535")}
      {control("Send", "↑", action.onAcceptAndSendRecording, "#15754d")}
    </>}
  </View>;
  return {
    ...props,
    attachmentSlot: React.cloneElement(props.attachmentSlot, { inline: true, stop: action.onCancelRecording }),
    inputWrapperStyle: [props.inputWrapperStyle, { opacity: 1 }],
    inputPointerEvents: "auto",
    surface: React.cloneElement(props.surface, {}, React.cloneElement(field, { editable: !finishing })),
    toolbar: React.cloneElement(row, {}, left, controls),
    overlay: null,
  };
}

export default function contribute(plugin: PluginClientContext) {
  if (Platform.OS !== "ios") return;
  const module = require("react/jsx-runtime");
  const runtime = module.default ?? module;
  const original = runtime.jsx;
  if (typeof original !== "function" || !Object.getOwnPropertyDescriptor(runtime, "jsx")?.writable) return;

  const { choose, host } = installSettings(plugin);
  function opener() {
    let choice: ReturnType<typeof choose>;
    return (partial: (text: string) => void, notify: (seq?: number) => void, replay: boolean) => {
      // Reconnect may replay an entire recording. Keep its original destination.
      if (!replay || !choice) choice = choose();
      return connect({
        listen(event, closed) {
          const controller = new AbortController();
          const ready = choice.then(id => {
            if (controller.signal.aborted) return;
            return plugin.subscribe(listen, id, value => {
              // Pin the resolved host URL (or built-in) before accepting audio.
              if ("stream" in value) choice = Promise.resolve(value.destination);
              event(value);
            }, { onClosed: closed, signal: controller.signal }).ready;
          });
          return Object.assign(() => controller.abort(), { ready });
        },
        write: (stream, chunks) => plugin.rpc(audio, { stream, chunks }),
        report: () => Alert.alert("Dictation interrupted",
          "Check the selected connection in Live Transcription settings and retry."),
      }, partial, notify);
    };
  }

  const disposers = new Set<() => void>();
  type Session = ReturnType<typeof createPreview> & { chat: string; host: string };
  const inputs = new WeakMap<object, Session>();
  let enabled = true;

  // The attachment slot passes through to ComposerInputPresentation unchanged.
  // Use it to match the controls without guessing which chat is focused.
  function Slot({ session, children, inline, stop }: {
    session: Session; children: React.ReactNode; inline?: boolean | "paused"; stop?: () => void;
  }) {
    const stopRecording = React.useRef(stop);
    React.useLayoutEffect(() => {
      // Processing still belongs to this recording until Paseo returns to idle.
      if (!enabled || inline === undefined) return;
      if (inline !== "paused") stopRecording.current = stop;
      session.setInline(inline);
    }, [session, inline, stop]);
    React.useLayoutEffect(() => {
      if (!enabled) return;
      const unlisten = session.mount(() => stopRecording.current?.());
      const dispose = () => {
        unlisten();
        // After plugin unload Paseo would append the whole recording to the edits.
        if (!enabled) stopRecording.current?.();
      };
      disposers.add(dispose);
      return () => {
        if (disposers.delete(dispose)) dispose();
      };
    }, [session]);
    return children;
  }

  function jsx(type: any, props: any, key: any) {
    if (enabled && props?.attachmentSlot?.type === Slot && props.inputWrapperRef) {
      return original(type, recordingProps(props), key);
    }
    const client = props?.client;
    if (enabled && client && props.ref && typeof props.ref === "object" &&
        props.voiceAgentId && props.voiceServerId &&
        "editingSession" in props && "isReadyForDictation" in props &&
        ["startDictationStream", "finishDictationStream", "cancelDictationStream", "on",
          "sendDictationStreamChunk", "subscribeRawMessages",
          "subscribeConnectionStatus"].every(name => typeof client[name] === "function") &&
        ownsInput(plugin, host(), props)) {
      let session = inputs.get(props.ref);
      if (!session || session.client !== client || session.chat !== props.voiceAgentId || session.host !== props.voiceServerId) {
        session = { ...createPreview(client, props.ref, opener()), chat: props.voiceAgentId, host: props.voiceServerId };
        inputs.set(props.ref, session);
      }
      const current = session;
      return original(type, {
        ...props, client: current.scoped,
        attachmentSlot: <Slot session={current}>{props.attachmentSlot}</Slot>,
        onChangeText: (text: string) => current.change(text, props.onChangeText),
        onSubmit: (payload: any) => props.onSubmit(current.submit(payload)),
        onQueue: props.onQueue && ((payload: any) => props.onQueue(current.submit(payload))),
      }, key);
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
