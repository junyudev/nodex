import type { ModUiEvent, ModUiProblem } from "../../../../shared/mods/ui/protocol";
import { readModUiTree, type ModUiNode, type ModUiTree } from "../../../../shared/mods/ui/tree";

/** How long after a person's action the view may still act on their behalf, such as open a link. */
const ACTION_WINDOW_MS = 5_000;

const asRecord = (value: unknown): Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};

/** What one native view shows now, and the way back to its code for what a person does in it. */
export class ModUiStore {
  readonly #listeners = new Set<() => void>();
  readonly #reported = new Set<string>();
  readonly #send: (event: ModUiEvent) => void;
  readonly #report: (problem: ModUiProblem) => void;
  #tree: ModUiTree = [];
  #drawn = false;
  #settled = false;
  #sent = 0;
  #acknowledged = 0;
  #lastAction = Number.NEGATIVE_INFINITY;

  constructor(options: {
    readonly send: (event: ModUiEvent) => void;
    readonly report: (problem: ModUiProblem) => void;
  }) {
    this.#send = options.send;
    this.#report = options.report;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
  readonly getTree = (): ModUiTree => this.#tree;
  /** Whether the tree on screen has the effects of this event, and of every one before it. */
  readonly hasAcknowledged = (seq: number): boolean => this.#acknowledged >= seq;

  /** True once a first tree was drawn, so what appears now appears in front of the person. */
  get settled(): boolean {
    return this.#settled;
  }

  /** Shows a tree that was already checked, for a picture of the view. */
  show(tree: ModUiTree): void {
    this.#tree = tree;
    for (const listener of this.#listeners) listener();
  }

  /**
   * Takes a `ui/render` message. An invalid tree leaves the last one on screen. Returns whether
   * there is anything to show.
   */
  receive(message: unknown): boolean {
    const { tree, ack } = asRecord(message);
    const read = readModUiTree(tree, this.#tree);
    if (read.status === "rejected") {
      this.#problem({ message: read.message, ...(!this.#drawn && { fatal: true }) });
      return this.#drawn;
    }
    for (const problem of read.problems) this.#problem({ message: problem });
    this.#settled = this.#drawn;
    this.#drawn = true;
    this.#tree = read.tree;
    if (typeof ack === "number") this.#acknowledged = Math.min(ack, this.#sent);
    for (const listener of this.#listeners) listener();
    return true;
  }

  /** Tells the view what a person did. Returns the event's number, or 0 when nothing listens. */
  emit(node: ModUiNode, name: string, value?: string | boolean): number {
    this.#lastAction = performance.now();
    if (node.props[name] !== true) return 0;
    const seq = ++this.#sent;
    this.#send({ seq, node: node.id, name, ...(value !== undefined && { value }) });
    return seq;
  }

  /** Whether the person just did something here, as opposed to the view acting by itself. */
  followsAction(): boolean {
    return performance.now() - this.#lastAction < ACTION_WINDOW_MS;
  }

  #problem(problem: ModUiProblem): void {
    if (this.#reported.has(problem.message)) return;
    this.#reported.add(problem.message);
    this.#report(problem);
  }
}
