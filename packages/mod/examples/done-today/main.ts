import { defineMod } from "@nodex/mod";
import { recent, type DoneChat } from "./done";

export default defineMod({
  watch: {
    chat({ type, chat }, { stored }) {
      if (type !== "finished" && type !== "failed") return;
      const now = Date.now();
      const others = (stored.get<DoneChat[]>("chats") ?? []).filter(({ id }) => id !== chat.id);
      stored.set("chats", [
        { id: chat.id, title: chat.title, at: now, failed: type === "failed" },
        ...recent(others, now),
      ]);
    },
  },
  commands: {
    async "write-up"(_context, { stored, write, language }) {
      const chats = recent(stored.get<DoneChat[]>("chats") ?? [], Date.now());
      if (chats.length === 0)
        return language.startsWith("zh") ? "今天还没有完成的聊天。" : "No chat has finished today.";
      const list = chats.map(({ title, failed }) => `- ${title}${failed ? " (failed)" : ""}`);
      const text = await write(
        `Write a daily update of two or three sentences in the language "${language}" from these finished chats:\n${list.join("\n")}`,
      );
      stored.set("writeUp", { text, at: Date.now() });
      return { open: "today" };
    },
  },
});
