import { useEffect, useState } from "react";
import {
  Actions,
  Button,
  Empty,
  Item,
  List,
  Markdown,
  Stack,
  copyText,
  useNodex,
  useStored,
} from "@nodex/mod-ui";
import { recent, type DoneChat } from "../done";

const en = {
  none: "Nothing finished yet",
  hint: "A chat shows up here once its Agent is done.",
  copy: "Copy the write-up",
};
const zh: typeof en = {
  none: "还没有完成的聊天",
  hint: "智能体做完后，聊天会出现在这里。",
  copy: "复制小结",
};

export default function Today({ surface }: { surface: string }) {
  const { language, timeZone } = useNodex();
  const text = language.startsWith("zh") ? zh : en;
  const [kept] = useStored<DoneChat[]>("chats", []);
  const [writeUp] = useStored<{ text: string; at: number } | null>("writeUp", null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const chats = recent(kept, now);
  const time = new Intl.DateTimeFormat(language, { timeStyle: "short", timeZone });
  return (
    <Stack>
      {writeUp && surface !== "sidebar" && (
        <>
          <Actions>
            <Button icon="copy" label={text.copy} onClick={() => void copyText(writeUp.text)} />
          </Actions>
          <Markdown>{writeUp.text}</Markdown>
        </>
      )}
      {chats.length === 0 ? (
        <Empty icon="done" title={text.none} detail={text.hint} />
      ) : (
        <List>
          {chats.map(({ id, title, at, failed }) => (
            <Item
              key={id}
              title={title}
              detail={time.format(at)}
              icon={failed ? "warning" : "done"}
              tone={failed ? "warning" : "default"}
              href={`nodex://sessions/${id}`}
            />
          ))}
        </List>
      )}
    </Stack>
  );
}
