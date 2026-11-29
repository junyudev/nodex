import { useEffect, useState } from "react";
import {
  defineRendererCommand,
  invokePlainCommand,
  invokeRendererQuery,
} from "@/lib/renderer-command";
import type { PlainResultCommandChannel } from "../../../../shared/ipc-endpoint-policy";
import {
  MINI_PET_LIBRARY_CHANNEL,
  type MiniLook,
  type MiniPetLibrary,
} from "../../../../shared/mini-pet";

const command = <const Channel extends Extract<PlainResultCommandChannel, `mini:pet:${string}`>>(
  channel: Channel,
) =>
  defineRendererCommand({
    authority: "main",
    channel,
    key: channel.replaceAll(":", "."),
    owner: "mini-pet-library",
    protocol: { kind: "returned_value" },
  });

const installCommand = command("mini:pet:install");
const installFileCommand = command("mini:pet:install-file");
const cancelCommand = command("mini:pet:cancel-install");
const removeCommand = command("mini:pet:remove");
const chooseCommand = command("mini:pet:choose");
const setLookCommand = command("mini:pet:set-look");

export const readMiniPetLibrary = () => invokeRendererQuery("mini:pet:get");
export const installMiniPet = (id: string) => invokePlainCommand(installCommand, id);
export const installMiniPetFromFile = () => invokePlainCommand(installFileCommand);
export const cancelMiniPetInstall = () => invokePlainCommand(cancelCommand);
export const removeMiniPet = (id: string) => invokePlainCommand(removeCommand, id);
export const chooseMiniPet = (id: string | null) => invokePlainCommand(chooseCommand, id);
export const setMiniLook = (look: MiniLook) => invokePlainCommand(setLookCommand, look);

export function subscribeMiniPetLibrary(listener: (library: MiniPetLibrary) => void): () => void {
  return (
    window.api?.on(MINI_PET_LIBRARY_CHANNEL, (value) => listener(value as MiniPetLibrary)) ??
    (() => undefined)
  );
}

/** Read the Profile library and follow complete snapshots from Main. */
export function useMiniPetLibrary() {
  const [library, setLibrary] = useState<MiniPetLibrary | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    let active = true;
    let receivedEvent = false;
    const unsubscribe = subscribeMiniPetLibrary((next) => {
      receivedEvent = true;
      setLibrary(next);
      setError(null);
    });
    void readMiniPetLibrary().then(
      (initial) => {
        if (active && !receivedEvent) setLibrary(initial);
      },
      (reason: unknown) => {
        if (active && !receivedEvent) setError(reason);
      },
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);
  return { library, error, loading: library === null && error === null };
}
