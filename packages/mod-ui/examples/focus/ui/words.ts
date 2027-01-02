import { useNodex } from "@nodex/mod-ui";

const en = {
  focused: "Focused today",
  finished: "Finished",
  left: "Left",
  session: "Session",
  minutes: (count: number) => `${count} min`,
  add: "Add a task",
  start: "Start",
  stop: "Stop",
  remove: "Delete",
  chat: "Work on it with an Agent",
  more: "More for this task",
  none: "Nothing to do yet",
  hint: "Add one task, then start the timer on it.",
};

const zh: typeof en = {
  focused: "今天专注",
  finished: "已完成",
  left: "还剩",
  session: "每次时长",
  minutes: (count) => `${count} 分钟`,
  add: "添加任务",
  start: "开始",
  stop: "停止",
  remove: "删除",
  chat: "和智能体一起做",
  more: "这项任务的更多操作",
  none: "还没有任务",
  hint: "先添加一项任务，再对它开始计时。",
};

export const useWords = () => (useNodex().language.startsWith("zh") ? zh : en);
