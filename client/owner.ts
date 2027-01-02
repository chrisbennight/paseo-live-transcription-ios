import type { PluginClientContext } from "@getpaseo/plugin/client";

// Each host runs its own copy of this plugin. An existing chat is ours when our
// host knows the agent. The New workspace box has no agent yet, only a draft key,
// so match the host selected on that screen instead.
export function ownsInput(plugin: Pick<PluginClientContext, "composers">, host: string | undefined,
                          input: { voiceAgentId: string; voiceServerId: string }) {
  const id = input.voiceAgentId;
  if (id === "new-workspace" || id.startsWith("new-workspace:")) return input.voiceServerId === host;
  return plugin.composers({ agentId: id }).length > 0;
}
