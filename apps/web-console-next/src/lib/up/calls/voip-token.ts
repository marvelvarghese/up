/**
 * An iPhone's call push token for the native push registration
 * (../native-push.ts): read from the `UpCalls` plugin, and again whenever
 * PushKit gives a new one. Empty where there is no plugin.
 */
import type { NativePushDeps } from "../native-push";
import { nativeCallsPlugin } from "./native";

export async function nativeVoipSource(load: typeof nativeCallsPlugin = nativeCallsPlugin): Promise<Pick<NativePushDeps, "voip">> {
  const plugin = await load().catch(() => null);
  if (!plugin) return {};
  return {
    voip: {
      token: async () => (await plugin.voipToken()).token,
      onToken: async (listener) => {
        const handle = await plugin.addListener("voipToken", () => listener());
        return () => void handle.remove().catch(() => undefined);
      },
    },
  };
}
