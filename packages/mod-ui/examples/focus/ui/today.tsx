import { useState } from "react";
import {
  Button,
  Empty,
  Grid,
  Input,
  Item,
  List,
  Menu,
  MenuItem,
  Progress,
  Row,
  Select,
  Stack,
  Stat,
  Text,
  startChat,
} from "@nodex/mod-ui";
import { clock, useFocus, useNow } from "./tasks";
import { useWords } from "./words";

type Focus = ReturnType<typeof useFocus>;

export default function Today({ surface }: { surface: string }) {
  const focus = useFocus();
  const words = useWords();
  const compact = surface === "sidebar";
  return (
    <Stack gap={compact ? "tight" : "large"}>
      {!compact && <Totals focus={focus} />}
      <Running focus={focus} />
      {focus.tasks.length === 0 && !compact ? (
        <Empty icon="target" title={words.none} detail={words.hint} />
      ) : (
        <List>
          {focus.tasks.map((task) => {
            const running = focus.timer?.taskId === task.id;
            return (
              <Item
                key={task.id}
                title={task.title}
                detail={task.minutes > 0 ? words.minutes(task.minutes) : undefined}
                checked={task.doneOn !== null}
                selected={running}
                onCheck={() => focus.toggle(task.id)}
              >
                {!task.doneOn && !running && (
                  <Button
                    look="plain"
                    icon="play"
                    label={words.start}
                    onClick={() => focus.start(task.id)}
                  />
                )}
                {!compact && (
                  <Menu label={words.more}>
                    <MenuItem
                      icon="chat"
                      onClick={() =>
                        void startChat({ systemPrompt: "partner", message: task.title })
                      }
                    >
                      {words.chat}
                    </MenuItem>
                    <MenuItem icon="trash" danger onClick={() => focus.remove(task.id)}>
                      {words.remove}
                    </MenuItem>
                  </Menu>
                )}
              </Item>
            );
          })}
        </List>
      )}
      <AddTask focus={focus} />
    </Stack>
  );
}

function Totals({ focus }: { focus: Focus }) {
  const words = useWords();
  const done = focus.tasks.filter((task) => task.doneOn);
  const minutes = focus.tasks.reduce((sum, task) => sum + task.minutes, 0);
  return (
    <Grid columns={3}>
      <Stat label={words.focused} value={words.minutes(minutes)} />
      <Stat label={words.finished} value={done.length} />
      <Stat label={words.left} value={focus.tasks.length - done.length} />
    </Grid>
  );
}

function Running({ focus }: { focus: Focus }) {
  const words = useWords();
  const { timer } = focus;
  const now = useNow(timer !== null);
  const task = focus.tasks.find(({ id }) => id === timer?.taskId);
  if (!timer || !task) return null;
  const left = timer.endsAt - now;
  const length = timer.length * 60_000;
  return (
    <Stack gap="tight">
      <Row justify="between">
        <Text weight="medium" lines={1}>
          {task.title}
        </Text>
        <Row gap="tight">
          <Text numeric tone={left > 0 ? "default" : "success"}>
            {clock(left)}
          </Text>
          <Button look="plain" icon="stop" label={words.stop} onClick={focus.stop} />
        </Row>
      </Row>
      <Progress label={task.title} value={Math.min(length, length - left)} max={length} />
    </Stack>
  );
}

function AddTask({ focus }: { focus: Focus }) {
  const words = useWords();
  const [title, setTitle] = useState("");
  const add = () => {
    if (!title.trim()) return;
    focus.add(title.trim());
    setTitle("");
  };
  return (
    <Row>
      <Input
        label={words.add}
        hideLabel
        placeholder={words.add}
        value={title}
        onChange={setTitle}
        onSubmit={add}
      />
      <Select
        label={words.session}
        hideLabel
        value={focus.length}
        options={["15", "25", "50"].map((value) => ({
          value,
          label: words.minutes(Number(value)),
        }))}
        onChange={focus.setLength}
      />
    </Row>
  );
}
