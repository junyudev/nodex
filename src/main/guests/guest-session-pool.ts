import { randomUUID } from "node:crypto";
import type { Session, WebContents } from "electron";
import type { WebContentsDestructionSubscriptions } from "../platform/electron/WebContentsDestructionSubscriptions";

export interface GuestSessionLease<S = Session> {
  readonly partition: string;
  readonly session: S;
  readonly retire: (cleanup: () => Promise<void>) => Promise<boolean>;
}

/** Electron owns contexts until shutdown. Only successfully cleaned leases can be lent again. */
export function makeGuestSessionPool<S extends object>(
  namespace: string,
  create: (partition: string) => S,
) {
  const prefix = `${namespace}physical-${randomUUID()}-`;
  const available: Array<{ partition: string; session: S }> = [];
  const owned = new WeakSet<S>();
  let next = 0;

  return {
    owns: (session: S) => owned.has(session),
    acquire: (): GuestSessionLease<S> => {
      const slot =
        available.pop() ??
        (() => {
          const partition = `${prefix}${next++}`;
          const session = create(partition);
          owned.add(session);
          return { partition, session };
        })();
      let retirement: Promise<boolean> | undefined;
      return {
        ...slot,
        retire: (cleanup) => {
          if (retirement) return retirement;
          let settle!: (clean: boolean) => void;
          retirement = new Promise<boolean>((resolve) => {
            settle = resolve;
          });
          const clean = async () => cleanup();
          void clean().then(
            () => {
              available.push(slot);
              settle(true);
            },
            () => settle(false),
          );
          return retirement;
        },
      };
    },
  };
}

export type GuestSessionPool = ReturnType<typeof makeGuestSessionPool<Session>>;

type SubscribeDestruction = WebContentsDestructionSubscriptions["Service"]["subscribe"];

async function destroyGuest(guest: WebContents, subscribe: SubscribeDestruction): Promise<void> {
  if (guest.isDestroyed()) return;
  let unsubscribe = () => {};
  const destroyed = new Promise<void>((resolve) => {
    unsubscribe = subscribe(guest, resolve);
  });
  try {
    guest.close({ waitForBeforeUnload: false });
    await destroyed;
    if (!guest.isDestroyed()) throw new Error("Guest WebContents did not close");
  } finally {
    unsubscribe();
  }
}

/** Manual and automatic clearing both attempt every data store before reporting failure. */
export async function clearGuestSessionData(
  session: Session,
  siteDataClears: readonly (() => Promise<void>)[] = [() => session.clearData()],
): Promise<void> {
  const results = await Promise.allSettled(
    [
      ...siteDataClears,
      () => session.clearCodeCaches({}),
      () => session.clearAuthCache(),
      () => session.clearHostResolverCache(),
    ].map((clear) => Promise.resolve().then(clear)),
  );
  const failures = results.flatMap((result) =>
    result.status === "rejected" ? [result.reason as unknown] : [],
  );
  if (failures.length) throw new AggregateError(failures, "Guest Session data cleanup failed");
}

/** Fence networking before closing guests. Enumeration also finds guests still attaching. */
export function retireGuestSession(
  lease: GuestSessionLease,
  scheme: string,
  allContents: () => readonly WebContents[],
  subscribeDestruction: SubscribeDestruction,
  previousClear?: Promise<unknown>,
): Promise<boolean> {
  const { session } = lease;
  return lease.retire(async () => {
    let denied = false;
    try {
      session.webRequest.onBeforeRequest((_details, callback) => callback({ cancel: true }));
      denied = true;
    } catch {
      // Still retire the WebContents, but a failed network fence disqualifies the Session.
    }
    // Electron creates the native guest synchronously after will-attach returns.
    await Promise.resolve();
    const guests = allContents().filter(
      (guest) => !guest.isDestroyed() && guest.session === session,
    );
    await Promise.all(guests.map((guest) => destroyGuest(guest, subscribeDestruction)));
    if (session.protocol.isProtocolHandled(scheme)) session.protocol.unhandle(scheme);
    session.webRequest.onBeforeSendHeaders(null);
    await previousClear?.catch(() => {});
    // Stop outstanding traffic before clearing cookies or authentication state.
    try {
      await session.closeAllConnections();
    } finally {
      await clearGuestSessionData(session);
    }
    if (!denied) throw new Error("Could not deny network access for the retired guest Session");
  });
}
