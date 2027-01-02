import * as React from "react";
import { Alert } from "react-native";
import { useSettings, type PluginClientContext, type PluginHostProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsInput, SettingsRow, SettingsSection,
  SettingsSelect } from "@getpaseo/plugin/client/ui";
import { configured, connection, profiles, selection, testConnection, type Connection } from "../shared/profiles";

export function installSettings(plugin: PluginClientContext) {
  const readers = new Set<() => string | null>();
  const waiting = new Set<() => void>();
  let hostId: string | undefined;

  // Device settings need Paseo's plugin context. The pill slot mounts on
  // compact and wide chats even when the toolbar moves into a sheet. The New
  // workspace screen has no pills, so its own item slot does the same job.
  function Selection({ host }: PluginHostProps) {
    // Paseo renders the setup fields before the message box. Record the host
    // now so the box is ready on its first render. It never changes for a plugin copy.
    hostId = host.id;
    const device = useSettings(selection);
    const value = device.status === "ready" ? device.values.hosts[host.id] ?? null : undefined;
    React.useLayoutEffect(() => {
      if (value === undefined) return;
      // Never reuse a choice from a closed chat while a new one loads.
      const read = () => value;
      readers.add(read);
      for (const wake of waiting) wake();
      return () => { readers.delete(read); };
    }, [value]);
    return null;
  }

  function Settings({ host }: PluginHostProps) {
    const device = useSettings(selection);
    const shared = useSettings(profiles);
    const [managed, setManaged] = React.useState<string | null>();
    const [draft, edit] = React.useState<{ profile: Connection; revision: string }>();
    const [testing, test] = React.useState(false);
    function refresh() {
      plugin.rpc(configured, null).then(setManaged, () => Alert.alert("Could not read host settings"));
    }
    React.useEffect(refresh, []);
    if (device.status !== "ready" || shared.status !== "ready" || managed === undefined)
      return <SettingsCard><SettingsAction label="Waiting for connection settings" actionLabel="Retry"
        onPress={() => { void shared.reload(); void device.reload(); refresh(); }} /></SettingsCard>;

    const saved = shared.values.profiles;
    const current = device.values.hosts[host.id] ?? "default";
    const options = [
      { value: "default", label: managed ? "Host default (Parakeet)" : "Host default (Paseo)" },
      { value: "paseo", label: "Paseo built-in" },
    ];
    if (managed) options.push({ value: managed, label: "Host Parakeet" });
    for (const p of saved) options.push({ value: p.id, label: p.name });
    const missing = !options.some(option => option.value === current);
    if (missing) options.push({ value: current, label: "Connection removed or changed" });

    function check(id: string) {
      test(true);
      plugin.rpc(testConnection, id).then(
        status => Alert.alert("Connection test", status),
        () => Alert.alert("Test failed", "Check the saved connection and host key settings."),
      ).finally(() => test(false));
    }

    if (draft) {
      const p = draft.profile;
      const field = (key: keyof Connection, label: string, placeholder?: string) =>
        <SettingsInput label={label} initialValue={p[key]} placeholder={placeholder}
          onChangeText={value => edit(old => old && ({ ...old, profile: { ...old.profile, [key]: value } }))} />;
      const save = async (remove: boolean) => {
        const next = saved.filter(item => item.id !== p.id);
        if (!remove) {
          const result = connection.safeParse(p);
          if (!result.success) return Alert.alert("Check this connection", result.error.issues[0].message);
          next.push(result.data);
        }
        if (await shared.save({ profiles: next }, draft.revision)) edit(undefined);
      };
      return <SettingsSection title={p.id ? "Edit connection" : "Add connection"}>
        <SettingsCard>
          {field("name", "Name")}
          {field("endpoint", "WebSocket endpoint", "wss://example.com/v1/realtime?intent=transcription")}
          {field("model", "Model (optional)")}
          <SettingsRow label="Keep keys on the host" hint="Never paste a key into a URL. Changing the endpoint or model requires selecting the connection again." />
          <SettingsAction label="Shared connection" actionLabel="Save" disabled={shared.saving}
            error={shared.saveError} onPress={() => void save(false)} />
          <SettingsAction label="Discard changes" actionLabel="Cancel" disabled={shared.saving}
            onPress={() => { edit(undefined); void shared.reload(); }} />
          {p.id && <SettingsAction label="Remove for everyone" actionLabel="Remove" disabled={shared.saving}
            onPress={() => Alert.alert("Remove connection?", "Other devices using it must choose again.", [
              { text: "Cancel" }, { text: "Remove", style: "destructive", onPress: () => void save(true) },
            ])} />}
        </SettingsCard>
      </SettingsSection>;
    }

    const begin = (profile: Connection) => edit({ profile, revision: shared.revision });
    return <>
      <SettingsSection title="This device">
        <SettingsCard>
          <SettingsSelect label="Next recording" value={current} options={options} disabled={device.saving}
            error={missing ? "Select a connection before recording." : device.saveError}
            onValueChange={id => void device.save({ hosts: { ...device.values.hosts, [host.id]: id } }, device.revision)} />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Connections">
        <SettingsCard>
          <SettingsRow label={host.label} hint="Anyone who can manage this host can edit and use shared connections. Tests send no audio." />
          {managed && <SettingsAction label="Host Parakeet" actionLabel="Test" disabled={testing} onPress={() => check(managed)} />}
          {saved.map(p => <React.Fragment key={p.id}>
            <SettingsAction label={p.name} hint={p.endpoint} actionLabel="Edit" onPress={() => begin(p)} />
            <SettingsAction label={p.model || "Server default"} actionLabel="Test" disabled={testing} onPress={() => check(p.id)} />
          </React.Fragment>)}
          <SettingsAction label="New connection" actionLabel="Add"
            onPress={() => begin({ id: "", name: "", endpoint: "", model: "" })} />
        </SettingsCard>
      </SettingsSection>
    </>;
  }

  plugin.addSettingsScreen({ id: "connections", title: "Connections", icon: "Mic", Component: Settings });
  plugin.addComposerPillItem({ id: "selection", title: "Dictation connection", Component: Selection });
  plugin.addNewWorkspaceItem({ id: "selection", Component: Selection });
  async function choose() {
    if (!readers.size) await new Promise<void>(resolve => {
      const wake = () => {
        clearTimeout(timer);
        waiting.delete(wake);
        resolve();
      };
      const timer = setTimeout(wake, 3000);
      waiting.add(wake);
    });
    const selected = readers.values().next().value?.();
    if (selected === undefined) throw new Error("Device settings unavailable");
    return selected === "default" ? null : selected;
  }
  return { choose, host: () => hostId };
}
