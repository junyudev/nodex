import { useSyncExternalStore } from "react";
import { useStored } from "@nodex/mod-ui";

export interface Task {
  id: string;
  title: string;
  minutes: number;
  doneOn: string | null;
}

/** The running timer, as the moment it ends, so it stays right while no view is open. */
export interface Timer {
  taskId: string;
  endsAt: number;
  length: number;
}

const today = () => new Date().toDateString();

/** The Mod's whole state. The sidebar section and the rail view read the same values. */
export function useFocus() {
  const [tasks, setTasks] = useStored<Task[]>("tasks", []);
  const [timer, setTimer] = useStored<Timer | null>("timer", null);
  const [length, setLength] = useStored("length", "25");
  const shown = tasks.filter((task) => !task.doneOn || task.doneOn === today());

  const credit = (ended: Timer) => {
    const left = Math.max(0, ended.endsAt - Date.now());
    const minutes = Math.round((ended.length * 60_000 - left) / 60_000);
    setTasks((all) =>
      all.map((task) =>
        task.id === ended.taskId ? { ...task, minutes: task.minutes + minutes } : task,
      ),
    );
  };

  return {
    tasks: shown,
    timer,
    length,
    setLength,
    add: (title: string) =>
      setTasks((all) => [...all, { id: crypto.randomUUID(), title, minutes: 0, doneOn: null }]),
    remove: (id: string) => setTasks((all) => all.filter((task) => task.id !== id)),
    toggle: (id: string) =>
      setTasks((all) =>
        all.map((task) =>
          task.id === id ? { ...task, doneOn: task.doneOn ? null : today() } : task,
        ),
      ),
    start: (taskId: string) => {
      if (timer) credit(timer);
      const minutes = Number(length);
      setTimer({ taskId, endsAt: Date.now() + minutes * 60_000, length: minutes });
    },
    stop: () => {
      if (timer) credit(timer);
      setTimer(null);
    },
  };
}

const second = () => Math.ceil(Date.now() / 1000);
const eachSecond = (changed: () => void) => {
  const tick = setInterval(changed, 1000);
  return () => clearInterval(tick);
};
const never = () => () => {};

/** The current time in whole seconds, followed only while `running`. */
export function useNow(running: boolean) {
  return useSyncExternalStore(running ? eachSecond : never, second) * 1000;
}

export function clock(milliseconds: number) {
  const seconds = Math.max(0, Math.ceil(milliseconds / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
