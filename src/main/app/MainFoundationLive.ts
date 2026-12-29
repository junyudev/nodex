import * as SpacePageFileHosts from "../page-files/SpacePageFileHosts";
import * as NodeServices from "../platform/node/NodeServices";
import * as Layer from "effect/Layer";
import { BrowserProfileHelperPlatform } from "../browser/browser-profile-helper-client";
import * as ElectronApp from "../platform/electron/ElectronApp";
import * as ElectronDesktop from "../platform/electron/ElectronDesktop";
import * as ElectronPrivacy from "../platform/electron/ElectronPrivacy";
import * as NativeNotificationAuthorization from "../platform/electron/NativeNotificationAuthorization";
import * as SecretEncryption from "../platform/electron/SecretEncryption";
import * as ElectronIpc from "../platform/electron/ElectronIpc";
import * as ElectronSessionHost from "../platform/electron/ElectronSessionHost";
import * as ElectronWindowHost from "../platform/electron/ElectronWindowHost";
import * as BrowserProfileHelperNode from "../platform/node/BrowserProfileHelperNode";
import * as MainFatalIncidentStore from "../platform/node/MainFatalIncidentStore";
import * as ApplicationSettings from "../settings/ApplicationSettings";
import * as TemporaryAssets from "../local-store/TemporaryAssets";
import * as MainConfig from "./MainConfig";
import * as MainCleanup from "./MainCleanup";
import * as MainObservability from "./MainObservability";
import * as MainShutdown from "./MainShutdown";
import * as ScopedCallbackRuntime from "./ScopedCallbackRuntime";

export type MainFoundation =
  | MainConfig.MainConfig
  | MainCleanup.MainCleanup
  | MainObservability.MainObservability
  | MainShutdown.MainShutdown
  | ScopedCallbackRuntime.ScopedCallbackRuntime
  | ElectronApp.ElectronApp
  | ElectronDesktop.ElectronDesktop
  | ElectronPrivacy.ElectronPrivacy
  | NativeNotificationAuthorization.NativeNotificationAuthorization
  | ElectronIpc.ElectronIpc
  | ElectronIpc.ElectronSyncIpc
  | ElectronIpc.ElectronSpaceIpc
  | ElectronSessionHost.ElectronSessionHost
  | ElectronWindowHost.ElectronWindowHost
  | BrowserProfileHelperPlatform
  | ApplicationSettings.ApplicationSettings
  | TemporaryAssets.TemporaryAssets
  | NodeServices.NodeServices
  | SpacePageFileHosts.SpacePageFileHosts;

const electronPlatform = Layer.mergeAll(
  ElectronApp.live,
  ElectronDesktop.live,
  ElectronPrivacy.live,
  ElectronIpc.live,
  ElectronSessionHost.live,
  ElectronWindowHost.live,
);

const nodePlatform = BrowserProfileHelperNode.live.pipe(Layer.provideMerge(NodeServices.layer));

export const make = (config: unknown): Layer.Layer<MainFoundation, MainConfig.MainConfigError> => {
  const environment = Layer.mergeAll(
    MainConfig.layer(config),
    MainCleanup.layer,
    MainShutdown.layer,
    ScopedCallbackRuntime.layer,
    nodePlatform,
  );
  const base = MainObservability.layer.pipe(
    Layer.provide(MainFatalIncidentStore.live),
    Layer.provideMerge(environment),
  );
  const profileServices = Layer.mergeAll(
    ApplicationSettings.live.pipe(Layer.provide(SecretEncryption.live)),
    TemporaryAssets.live,
    SpacePageFileHosts.live,
    NativeNotificationAuthorization.live,
  ).pipe(Layer.provideMerge(base));
  return electronPlatform.pipe(Layer.provideMerge(profileServices));
};
