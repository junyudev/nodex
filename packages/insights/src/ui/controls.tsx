import { useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";

/** Pill tabs, as Nodex draws a page's browse controls. */
export function Tabs<Key extends string>({
  label,
  tabs,
  selected,
  onSelect,
}: {
  readonly label: string;
  readonly tabs: readonly { readonly key: Key; readonly name: string }[];
  readonly selected: Key;
  readonly onSelect: (key: Key) => void;
}) {
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (step === 0) return;
    const index = tabs.findIndex((tab) => tab.key === selected);
    const next = tabs[(index + step + tabs.length) % tabs.length];
    if (!next) return;
    event.preventDefault();
    onSelect(next.key);
    const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=tab]");
    buttons[tabs.indexOf(next)]?.focus();
  };
  return (
    <div role="tablist" aria-label={label} className="tabs" onKeyDown={move}>
      {tabs.map((tab) => (
        <button
          key={tab.key}
          type="button"
          role="tab"
          aria-selected={tab.key === selected}
          tabIndex={tab.key === selected ? 0 : -1}
          className="tab"
          onClick={() => onSelect(tab.key)}
        >
          {tab.name}
        </button>
      ))}
    </div>
  );
}

export function Button({
  tone = "quiet",
  disabled,
  onClick,
  children,
}: {
  readonly tone?: "quiet" | "primary" | "outline";
  readonly disabled?: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <button type="button" className={`button ${tone}`} disabled={disabled} onClick={onClick}>
      {children}
    </button>
  );
}

export function Switch({
  label,
  checked,
  onChange,
}: {
  readonly label: string;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className="switch"
      onClick={() => onChange(!checked)}
    >
      <span className="switch-thumb" />
    </button>
  );
}

export function Segmented<Value extends string>({
  label,
  value,
  options,
  onChange,
}: {
  readonly label: string;
  readonly value: Value;
  readonly options: readonly {
    readonly value: Value;
    readonly label: string;
    readonly lang?: string;
  }[];
  readonly onChange: (value: Value) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="segmented">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          lang={option.lang}
          aria-checked={option.value === value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

type ToastTone = "success" | "info" | "danger";
interface Toast {
  readonly id: number;
  readonly tone: ToastTone;
  readonly text: string;
}

const TOAST_MS = 2600;
let toastState: Toast | null = null;
let toastId = 0;
let toastTimer: number | undefined;
const toastListeners = new Set<() => void>();

const publishToast = (next: Toast | null) => {
  toastState = next;
  for (const listener of toastListeners) listener();
};

/** One short confirmation at a time, at the bottom of the page; it leaves on its own. */
export function toast(tone: ToastTone, text: string) {
  window.clearTimeout(toastTimer);
  publishToast({ id: ++toastId, tone, text });
  toastTimer = window.setTimeout(() => publishToast(null), TOAST_MS);
}

const subscribeToast = (listener: () => void) => {
  toastListeners.add(listener);
  return () => toastListeners.delete(listener);
};

export function ToastViewport() {
  const current = useSyncExternalStore(subscribeToast, () => toastState);
  return (
    <div role="status" aria-live="polite" className="toast-viewport">
      {current !== null ? (
        <div key={current.id} className={`toast ${current.tone}`}>
          {current.text}
        </div>
      ) : null}
    </div>
  );
}
