import { createContext, type ReactNode } from "react";
import createReconciler from "react-reconciler";
import {
  ConcurrentRoot,
  DefaultEventPriority,
  DiscreteEventPriority,
  NoEventPriority,
} from "react-reconciler/constants";
import type { ModUiEvent, ModUiWireNode } from "../../../src/shared/mods/ui/protocol";

/** Renders React elements into a tree of plain objects instead of a page. */

type Props = Readonly<Record<string, unknown>>;
type Child = Instance | TextInstance;
interface Instance {
  readonly id: number;
  readonly type: string;
  props: Props;
  hidden: boolean;
  readonly children: Child[];
}
interface TextInstance {
  text: string;
  hidden: boolean;
}
interface Surface {
  readonly children: Child[];
  readonly committed: () => void;
}

/** JSON for the trip to Nodex. Listeners become `true`; anything else that is no data is dropped. */
function wireValue(value: unknown, depth = 0): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "function") return depth === 0 ? true : undefined;
  if (typeof value !== "object" || depth > 4) return undefined;
  if (Array.isArray(value)) return value.map((item) => wireValue(item, depth + 1) ?? null);
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, wireValue(item, depth + 1)]),
  );
}

function wireNodes(children: readonly Child[]): (ModUiWireNode | string)[] {
  const nodes: (ModUiWireNode | string)[] = [];
  for (const child of children) {
    if (child.hidden) continue;
    if ("text" in child) {
      if (child.text) nodes.push(child.text);
      continue;
    }
    const props: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(child.props))
      if (key !== "children" && value !== undefined) props[key] = wireValue(value);
    nodes.push({
      i: child.id,
      t: child.type,
      ...(Object.keys(props).length > 0 && { p: props }),
      ...(child.children.length > 0 && { c: wireNodes(child.children) }),
    });
  }
  return nodes;
}

const remove = (children: Child[], child: Child) => {
  const index = children.indexOf(child);
  if (index >= 0) children.splice(index, 1);
};
const append = (children: Child[], child: Child) => {
  remove(children, child);
  children.push(child);
};
const insert = (children: Child[], child: Child, before: Child) => {
  remove(children, child);
  children.splice(children.indexOf(before), 0, child);
};

const instances = new Map<number, Instance>();
let nextId = 0;
let updatePriority: number = NoEventPriority;
const ROOT_CONTEXT = {};

const config = {
  rendererVersion: "1",
  rendererPackageName: "@nodex/mod-ui",
  extraDevToolsConfig: null,
  supportsMutation: true,
  supportsPersistence: false,
  supportsHydration: false,
  supportsMicrotasks: true,
  scheduleMicrotask: queueMicrotask,
  isPrimaryRenderer: true,
  warnsIfNotActing: false,
  noTimeout: -1,
  scheduleTimeout: (run: () => void, delay?: number) => window.setTimeout(run, delay),
  cancelTimeout: (id: number) => window.clearTimeout(id),

  createInstance(type: string, props: Props): Instance {
    const instance = { id: ++nextId, type, props, hidden: false, children: [] };
    instances.set(instance.id, instance);
    return instance;
  },
  createTextInstance: (text: string): TextInstance => ({ text, hidden: false }),
  appendInitialChild: (parent: Instance, child: Child) => append(parent.children, child),
  finalizeInitialChildren: () => false,
  shouldSetTextContent: () => false,
  getRootHostContext: () => ROOT_CONTEXT,
  getChildHostContext: (context: object) => context,
  getPublicInstance: () => null,
  prepareForCommit: () => null,
  resetAfterCommit: (surface: Surface) => surface.committed(),
  preparePortalMount() {},
  detachDeletedInstance: (instance: Instance) => void instances.delete(instance.id),

  appendChild: (parent: Instance, child: Child) => append(parent.children, child),
  appendChildToContainer: (surface: Surface, child: Child) => append(surface.children, child),
  insertBefore: (parent: Instance, child: Child, before: Child) =>
    insert(parent.children, child, before),
  insertInContainerBefore: (surface: Surface, child: Child, before: Child) =>
    insert(surface.children, child, before),
  removeChild: (parent: Instance, child: Child) => remove(parent.children, child),
  removeChildFromContainer: (surface: Surface, child: Child) => remove(surface.children, child),
  clearContainer: (surface: Surface) => void surface.children.splice(0),
  commitTextUpdate(instance: TextInstance, _previous: string, text: string) {
    instance.text = text;
  },
  commitUpdate(instance: Instance, _type: string, _previous: Props, props: Props) {
    instance.props = props;
  },
  hideInstance(instance: Instance) {
    instance.hidden = true;
  },
  unhideInstance(instance: Instance) {
    instance.hidden = false;
  },
  hideTextInstance(instance: TextInstance) {
    instance.hidden = true;
  },
  unhideTextInstance(instance: TextInstance) {
    instance.hidden = false;
  },

  setCurrentUpdatePriority(priority: number) {
    updatePriority = priority;
  },
  getCurrentUpdatePriority: () => updatePriority,
  resolveUpdatePriority: () => updatePriority || DefaultEventPriority,
  resolveEventType: () => null,
  resolveEventTimeStamp: () => -1.1,
  shouldAttemptEagerTransition: () => false,
  trackSchedulerEvent() {},
  requestPostPaintCallback() {},
  NotPendingTransition: null,
  HostTransitionContext: createContext(null),
  resetFormInstance() {},
  maySuspendCommit: () => false,
  maySuspendCommitOnUpdate: () => false,
  maySuspendCommitInSyncRender: () => false,
  preloadInstance: () => true,
  startSuspendingCommit: () => null,
  suspendInstance() {},
  waitForCommitToBeReady: () => null,
  getSuspendedCommitReason: () => null,
  getInstanceFromNode: () => null,
  beforeActiveInstanceBlur() {},
  afterActiveInstanceBlur() {},
  prepareScopeUpdate() {},
  getInstanceFromScope: () => null,
};

// The published types trail the reconciler, whose configuration is checked by the view tests.
const reconciler = createReconciler(config as never) as unknown as {
  createContainer(
    surface: Surface,
    tag: number,
    hydration: null,
    strict: boolean,
    strictByDefault: null,
    idPrefix: string,
    onUncaughtError: (error: unknown) => void,
    onCaughtError: (error: unknown) => void,
    onRecoverableError: (error: unknown) => void,
    onDefaultTransitionIndicator: () => void,
  ): object;
  updateContainerSync(element: ReactNode, root: object, parent: null, callback: null): void;
  flushSyncWork(): void;
};

export interface ModUiRoot {
  render(element: ReactNode): void;
  read(): (ModUiWireNode | string)[];
  /** Runs the listener a person's action reaches, and everything it changes, before returning. */
  dispatch(event: ModUiEvent): void;
}

export function createRoot(options: {
  readonly committed: () => void;
  /** Rendering failed with no error boundary to catch it, so nothing is left on screen. */
  readonly failed: (error: unknown) => void;
  readonly reported: (error: unknown) => void;
}): ModUiRoot {
  const surface: Surface = { children: [], committed: options.committed };
  const root = reconciler.createContainer(
    surface,
    ConcurrentRoot,
    null,
    false,
    null,
    "",
    options.failed,
    options.reported,
    options.reported,
    () => {},
  );
  return {
    render(element) {
      reconciler.updateContainerSync(element, root, null, null);
      reconciler.flushSyncWork();
    },
    read: () => wireNodes(surface.children),
    dispatch({ node, name, value }) {
      const listener = instances.get(node)?.props[name];
      if (typeof listener !== "function") return;
      const previous = updatePriority;
      updatePriority = DiscreteEventPriority;
      try {
        const result: unknown = value === undefined ? listener() : listener(value);
        if (result instanceof Promise) result.catch(options.reported);
      } catch (error) {
        options.reported(error);
      } finally {
        updatePriority = previous;
        reconciler.flushSyncWork();
      }
    },
  };
}
