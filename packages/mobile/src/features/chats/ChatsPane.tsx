import { chatHasNews, type ChatShelf, type ChatSummary } from "@nodex/mobile-protocol";
import { useEffect, useMemo, useState } from "react";
import { LegendList } from "@legendapp/list/react-native";
import { RefreshControl, View } from "react-native";

import { useRootNavigation } from "../../navigation/types";
import { useChats, useConnection } from "../../runtime";
import { useChatSettlement } from "../chat/chat-settlement";
import { showActions } from "../../ui/action-sheet";
import { setArchived } from "../chat/chat-archive";
import { cn } from "../../ui/cn";
import { insetPadding, type ContentInsets } from "../../ui/ComposerLayout";
import { formatAge } from "../../ui/format";
import {
  Button,
  EmptyState,
  IconButton,
  SectionLabel,
  StatusDot,
  Tap,
  Txt,
} from "../../ui/primitives";
import { useColor } from "../../ui/tokens";
import { useNow } from "../../ui/use-now";
import { chatListRows, chatStatusTone, type ChatListRow } from "./chat-sections";

const STATUS_WORDS: Partial<Record<ChatSummary["status"], string>> = {
  running: "Working",
  background: "Working in the background",
  failed: "Run failed",
};

const ChatRow = ({ chat, now }: { readonly chat: ChatSummary; readonly now: number }) => {
  const navigation = useRootNavigation();
  const asking = chat.pendingRequestCount > 0;
  const unread = chatHasNews(chat);
  const tone = asking ? "warning" : chatStatusTone(chat.status);
  const line = asking
    ? (chat.attention ?? "Waiting for you")
    : (STATUS_WORDS[chat.status] ?? chat.preview);
  const changeSettlement = useChatSettlement();
  const settled = chat.settledAt !== null;
  const when = settled && !chat.archived ? chat.settledAt : chat.activityAt;
  const toggle = () =>
    void changeSettlement(
      chat.sessionId,
      settled ? { settled: false } : { settled: true, status: chat.status },
    );
  const archive = () => setArchived(chat.sessionId, true);
  const label = settled ? "Reopen chat" : "Settle chat";
  const offerActions = () =>
    showActions(chat.title, [
      { text: label, onPress: toggle },
      ...(chat.canManage ? [{ text: "Archive", onPress: archive }] : []),
    ]);
  const live = useConnection().status === "connected";
  const restorable = chat.archived && chat.canManage;
  return (
    <Tap
      className="flex-row gap-2.5 px-4 py-3"
      pressedClassName="active:bg-surface-2"
      onPress={() => navigation.navigate("Chat", { sessionId: chat.sessionId, title: chat.title })}
      onLongPress={live && !chat.archived ? offerActions : undefined}
      accessibilityActions={
        live && !chat.archived
          ? [
              { name: "settlement", label },
              ...(chat.canManage ? [{ name: "archive", label: "Archive" }] : []),
            ]
          : undefined
      }
      onAccessibilityAction={({ nativeEvent }) => {
        if (!live || chat.archived) return;
        if (nativeEvent.actionName === "settlement") toggle();
        if (nativeEvent.actionName === "archive" && chat.canManage) archive();
      }}
    >
      <View className="h-[23px] w-2 items-center justify-center">
        {tone ? <StatusDot tone={tone} /> : unread ? <StatusDot tone="accent" /> : null}
      </View>
      <View className="flex-1 gap-0.5">
        <View className="flex-row items-baseline gap-2">
          <Txt
            className={cn("flex-1 leading-[22px]", unread ? "font-semibold" : "font-medium")}
            numberOfLines={1}
          >
            {chat.title}
          </Txt>
          {when ? <Txt className="text-xs text-ink-3">{formatAge(when, now)}</Txt> : null}
        </View>
        <Txt className={cn("text-sm", asking ? "text-warning" : "text-ink-2")} numberOfLines={2}>
          {chat.projectName && !asking ? `${chat.projectName} · ${line}` : line}
        </Txt>
      </View>
      {live && settled && !chat.archived ? (
        <IconButton
          className="self-center"
          name="undo"
          size={18}
          label={`Reopen ${chat.title}`}
          onPress={toggle}
        />
      ) : null}
      {restorable ? (
        <Button
          compact
          className="self-center"
          label="Restore"
          accessibilityLabel={`Restore ${chat.title}`}
          onPress={() => setArchived(chat.sessionId, false)}
        />
      ) : null}
    </Tap>
  );
};

const rowKey = (row: ChatListRow): string =>
  row.type === "header" ? `header:${row.id}` : row.chat.sessionId;

/** Every chat in the Space, with what needs the person first. */
export const ChatsPane = ({
  query,
  insets,
  shelf = "open",
}: {
  readonly query: string;
  readonly shelf?: ChatShelf;
  readonly insets: ContentInsets;
}) => {
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query.trim()), 200);
    return () => clearTimeout(timer);
  }, [query]);
  const chats = useChats({ query: debounced || undefined, shelf });
  const rows = useMemo(() => chatListRows(chats.items, shelf), [shelf, chats.items]);
  const refreshColor = useColor("ink-3");
  const now = useNow();
  if (rows.length === 0) {
    return (
      <View className="flex-1" style={insetPadding(insets)}>
        {chats.loading ? null : chats.error ? (
          <EmptyState icon="warning" title="Couldn’t load chats" detail={chats.error} />
        ) : query ? (
          <EmptyState icon="search" title="No chats match" />
        ) : shelf === "settled" ? (
          <EmptyState icon="check" title="No settled chats" />
        ) : shelf === "archived" ? (
          <EmptyState icon="archive" title="No archived chats" />
        ) : (
          <EmptyState icon="chat" title="No chats yet" detail="Chats in this Space appear here." />
        )}
      </View>
    );
  }
  return (
    <LegendList
      contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: insets.bottom + 8 }}
      contentInsetAdjustmentBehavior="never"
      data={rows}
      estimatedItemSize={64}
      getItemType={(row) => row.type}
      keyExtractor={rowKey}
      keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled"
      onEndReached={chats.hasMore ? chats.loadMore : undefined}
      onEndReachedThreshold={0.5}
      recycleItems
      refreshControl={
        <RefreshControl
          progressViewOffset={insets.top}
          refreshing={false}
          onRefresh={chats.refresh}
          tintColor={refreshColor}
        />
      }
      scrollIndicatorInsets={{ top: insets.top, bottom: insets.bottom }}
      renderItem={({ item }) =>
        item.type === "header" ? (
          <SectionLabel className="px-4 pb-0.5 pt-4">{item.label}</SectionLabel>
        ) : (
          <ChatRow chat={item.chat} now={now} />
        )
      }
    />
  );
};
