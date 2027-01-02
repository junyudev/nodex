import { useState } from "react";
import {
  Button,
  Divider,
  Empty,
  Input,
  Item,
  List,
  Stack,
  Switch,
  useNodex,
  useStored,
} from "@nodex/mod-ui";

const en = {
  emails: "Hide email addresses",
  detail: "API keys are always hidden.",
  none: "No private words",
  hint: "A name or number you add here never reaches an Agent.",
  add: "Add a word",
  remove: "Remove",
};
const zh: typeof en = {
  emails: "隐藏邮箱地址",
  detail: "密钥总是会被隐藏。",
  none: "还没有私密词",
  hint: "在这里加上的名字或号码，智能体都不会读到。",
  add: "添加一个词",
  remove: "移除",
};

export default function PrivateWords() {
  const text = useNodex().language.startsWith("zh") ? zh : en;
  const [emails, setEmails] = useStored("emails", true);
  const [words, setWords] = useStored<string[]>("words", []);
  const [word, setWord] = useState("");
  const add = () => {
    const added = word.trim();
    if (added && !words.includes(added)) setWords((all) => [...all, added]);
    setWord("");
  };
  return (
    <Stack>
      <Switch label={text.emails} detail={text.detail} checked={emails} onChange={setEmails} />
      <Divider />
      {words.length === 0 ? (
        <Empty icon="eye-off" title={text.none} detail={text.hint} />
      ) : (
        <List>
          {words.map((kept) => (
            <Item key={kept} title={kept} icon="eye-off">
              <Button
                look="plain"
                icon="close"
                label={text.remove}
                onClick={() => setWords((all) => all.filter((other) => other !== kept))}
              />
            </Item>
          ))}
        </List>
      )}
      <Input
        label={text.add}
        hideLabel
        placeholder={text.add}
        value={word}
        onChange={setWord}
        onSubmit={add}
      />
    </Stack>
  );
}
