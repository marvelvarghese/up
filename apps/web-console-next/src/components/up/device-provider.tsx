"use client";

import * as React from "react";
import { onPanicWipe } from "@/lib/up/panic-wipe";
import { openCryptoStore, type CryptoClient } from "@saas/crypto";
import { useSession } from "@/lib/session";
import { DeviceSession, type DeviceState } from "@/lib/up/device-session";
import { cryptoStoreName } from "@/lib/up/device-record";
import { messageDatabaseName } from "@/lib/up/message-backend";
import { closePendingUploads, pendingUploadsDatabaseName } from "@/lib/up/media/pending-uploads";
import { thisDeviceName } from "@/lib/up/device-name";
import { openTabChannel, probeIndexedDb } from "./browser-ports";

interface DeviceCtx {
  state: DeviceState;
  /** Null for the moment before the session exists (first render, SSR). */
  session: DeviceSession<CryptoClient> | null;
}

const STARTING: DeviceState = { status: "starting", step: "opening" };
const Ctx = React.createContext<DeviceCtx>({ state: STARTING, session: null });

/**
 * Makes this browser a device of the signed-in member in one workspace, and
 * keeps it one (design §3.4 "First run"). One session per (workspace,
 * member): it owns the crypto worker and, through it, the store's lock.
 *
 * The next milestone's send and receive code gets the session from
 * `useDevice()` and calls `session.maintainPreKeys()` after it decrypts a
 * prekey message.
 */
export function DeviceProvider({
  orgId,
  userId,
  children,
}: {
  orgId: string;
  userId: string;
  children: React.ReactNode;
}) {
  const { client } = useSession();
  // The API port reads the client through a ref: a refreshed token must not
  // tear the device session down.
  const clientRef = React.useRef(client);
  clientRef.current = client;

  const [session, setSession] = React.useState<DeviceSession<CryptoClient> | null>(null);

  React.useEffect(() => {
    const messaging = () => clientRef.current.messaging;
    const created = new DeviceSession<CryptoClient>({
      orgId,
      userId,
      openStore: (options) => openCryptoStore(options),
      api: {
        registerDevice: (body) => messaging().registerDevice(orgId, body),
        listDevices: () => messaging().listDevices(orgId),
        revokeDevice: (deviceId) => messaging().revokeDevice(orgId, deviceId),
        getPreKeyCount: (deviceId) => messaging().getPreKeyCount(orgId, deviceId),
        replenishPreKeys: (deviceId, body) => messaging().replenishPreKeys(orgId, deviceId, body),
      },
      deviceName: thisDeviceName,
      storageAvailable: probeIndexedDb,
      now: () => Date.now(),
      channel: openTabChannel(cryptoStoreName(orgId, userId)),
    });
    setSession(created);
    void created.start();
    // A panic wipe closes the crypto store (and its worker) before deleting it.
    const offPanic = onPanicWipe(() => created.dispose());
    // Opened with no network (up-flow FL-6): ask the server once there is one.
    const onOnline = () => void created.confirm();
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("online", onOnline);
      offPanic();
      setSession(null);
      void created.dispose();
    };
  }, [orgId, userId]);

  const state = React.useSyncExternalStore(
    session ? session.subscribe : noSubscription,
    () => (session ? session.state : STARTING),
    () => STARTING,
  );

  // Signing this device out deletes its keys; its message history goes with them.
  React.useEffect(() => {
    if (state.status !== "signed_out" || typeof indexedDB === "undefined") return;
    try {
      indexedDB.deleteDatabase(messageDatabaseName(orgId, userId));
      // And what was still waiting to be uploaded (up-media MD-1).
      void closePendingUploads(pendingUploadsDatabaseName(orgId, userId)).then(() =>
        indexedDB.deleteDatabase(pendingUploadsDatabaseName(orgId, userId)),
      );
    } catch {
      /* nothing to delete */
    }
  }, [state.status, orgId, userId]);

  const value = React.useMemo(() => ({ state, session }), [state, session]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

function noSubscription(): () => void {
  return () => {};
}

export function useDevice(): DeviceCtx {
  return React.useContext(Ctx);
}
