/**
 * Calls for this device, put together (up-calls CL-1): the call manager over
 * the messenger, the relay route and a media layer.
 *
 * THE MEDIA LAYER. CL-1 ships the signalling and no media: there is no
 * layer in a deployed build yet (CL-2 adds the one over `RTCPeerConnection`),
 * so no call manager is made and a `call` payload is acked and ignored, as
 * on any older client. The end-to-end test supplies a layer with no media
 * (tests/web-console-next/e2e/fake-call-media.ts) by setting
 * `globalThis.__upTestCallMedia` before the page's scripts run; only then is
 * the manager also reachable as `globalThis.__upTestCalls`, so the test can
 * place and answer a call without a screen that does not exist yet. Setting
 * that global takes script running in the page, which already has everything
 * the page has. CL-2 removes both names.
 */
import type { CallRelayCredentialsResponse } from "@saas/contracts/messaging";
import type { Messenger } from "../messenger";
import { CallManager } from "./call-manager";
import type { CallMediaLayer } from "./media";
import { RelaySource } from "./relay";

interface TestHooks {
  __upTestCallMedia?: CallMediaLayer;
  __upTestCalls?: CallManager | null;
}

/** The media layer of this build, or null when it has none. */
export function callMediaLayer(): CallMediaLayer | null {
  return (globalThis as TestHooks).__upTestCallMedia ?? null;
}

export interface CallRuntimeOptions {
  messenger: Messenger;
  fetchRelay(): Promise<CallRelayCredentialsResponse>;
  media?: CallMediaLayer | null;
}

/** Start calls on a messenger. Null when this build has no media layer. */
export function startCalls({ messenger, fetchRelay, media = callMediaLayer() }: CallRuntimeOptions): CallManager | null {
  if (!media) return null;
  const host = messenger.calls;
  const calls = new CallManager({ host, media, relay: new RelaySource({ fetch: fetchRelay, now: () => host.now() }) });
  const hooks = globalThis as TestHooks;
  if (hooks.__upTestCallMedia) hooks.__upTestCalls = calls;
  return calls;
}

export function stopCalls(calls: CallManager): void {
  calls.stop();
  const hooks = globalThis as TestHooks;
  if (hooks.__upTestCalls === calls) hooks.__upTestCalls = null;
}
