import { LegendList } from "@legendapp/list/react-native";
import {
  inboxEntryKey,
  inboxScopeKey,
  type InboxBatch,
  type InboxEntry,
} from "@nodex/mobile-protocol";
import { useMemo } from "react";
import { View } from "react-native";

import { Markdown } from "../../markdown/Markdown";
import { plainMarkdownText, previewMarkdown } from "../../markdown/parse";
import { useRootNavigation } from "../../navigation/types";
import {
  discardCapture,
  retryCapture,
  useConnection,
  useHosts,
  useInbox,
  type InboxRow,
  type PendingCapture,
} from "../../runtime";
import { BottomAnchoredList } from "../../ui/BottomAnchoredList";
import { insetPadding, type ContentInsets } from "../../ui/ComposerLayout";
import { formatStreamTime } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { cn } from "../../ui/cn";
import { useChatSettlement } from "../chat/chat-settlement";
import { showActions } from "../../ui/action-sheet";
import { Button, EmptyState, IconButton, Tap, Txt, lightTap } from "../../ui/primitives";
import { useNow } from "../../ui/use-now";
import { spaceUnreachable } from "../home/ConnectionNotice";
import { useHomeState, type ReplyTarget } from "../home/home-state";
import {
  entryBrief,
  entryChatSession,
  entrySignature,
  type EntrySignature,
  isSetAside,
  snoozeLabel,
  outcomeLabel,
  proposalAction,
  proposalDestination,
  proposalSkills,
  sourceLabel,
  suggestionView,
  turnActionView,
} from "./inbox-presentation";
import { SuggestionCard, useAcceptProposal } from "./Suggestion";
import { useDecide } from "./use-decide";
import { useInboxScope } from "./use-inbox-choices";

// Whole class names, so the stylesheet compiler can see every one.
const SIGNATURE_TEXT: Readonly<Record<EntrySignature["tone"], string>> = {
  warning: "text-warning",
  accent: "text-accent",
  danger: "text-danger",
  "ink-3": "text-ink-3",
};

/** Who has the turn and why, with the row's time at the end of the same line. */
export const SignatureLine = ({
  entry,
  time,
}: {
  readonly entry: InboxEntry;
  readonly time: string | null;
}) => {
  const signature = entrySignature(entry);
  if (!signature) return null;
  return (
    <View className="flex-row items-center gap-1.5">
      <Icon name={signature.icon} size={15} color={signature.tone} />
      <Txt
        className={cn("flex-1 text-xs font-medium", SIGNATURE_TEXT[signature.tone])}
        numberOfLines={1}
      >
        {signature.label}
      </Txt>
      {time ? <Txt className="text-xs text-ink-3">{time}</Txt> : null}
    </View>
  );
};

const MessageRow = ({ message, now }: { readonly message: InboxEntry; readonly now: number }) => {
  const navigation = useRootNavigation();
  const preview = useMemo(() => previewMarkdown(message.body), [message.body]);
  // What someone else wrote reads as a brief: its headline, then three lines of its words.
  const brief = entryBrief(message);
  const excerpt = useMemo(() => plainMarkdownText(message.body), [message.body]);
  const headline = message.rowKind === "problem" ? message.title : (brief?.headline ?? null);
  const accept = useAcceptProposal();
  const setReplyTo = useHomeState((state) => state.setReplyTo);
  const { activeHostId } = useHosts();
  const time = formatStreamTime(Date.parse(message.submittedAt), now);
  const chatSessionId = entryChatSession(message);
  // Keep Turn actions outside the row’s navigation button so screen readers can focus each one.
  const view = suggestionView(message);
  const offer =
    view.kind === "offer" && !view.proposal.outdated && proposalSkills(view.proposal).length === 0
      ? view.proposal
      : null;
  const intake = message.rowKind === "intake";
  const deferred = intake && isSetAside(message.snooze, now);
  const metadata = [
    snoozeLabel(message, new Date(now)),
    intake && !deferred ? time : null,
    sourceLabel(message),
    outcomeLabel(message),
    !brief && (preview.cut || message.bodyTruncated) ? "More" : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <View className="gap-2 px-4 py-3.5">
      <Tap
        accessibilityActions={
          offer ? [{ name: "decide", label: proposalAction(offer.action).label }] : undefined
        }
        accessibilityHint={chatSessionId ? "Opens its chat" : "Opens the message"}
        onAccessibilityAction={() => {
          if (offer) void accept(message.id, offer);
        }}
        className="gap-1"
        pressedClassName="active:bg-surface-2"
        onPress={() =>
          chatSessionId
            ? navigation.navigate("Chat", { sessionId: chatSessionId })
            : navigation.navigate("Message", { pageId: message.id, initial: message })
        }
      >
        <SignatureLine entry={message} time={intake ? null : time} />
        {headline ? <Txt className="font-semibold leading-[22px]">{headline}</Txt> : null}
        {brief ? (
          excerpt ? (
            <Txt className={headline ? "text-ink-2" : "text-ink"} numberOfLines={3}>
              {excerpt}
            </Txt>
          ) : null
        ) : preview.text ? (
          <Markdown
            text={preview.text}
            selectable={false}
            actions={{ onOpenChat: (sessionId) => navigation.navigate("Chat", { sessionId }) }}
          />
        ) : null}
        <SuggestionCard message={message} />
      </Tap>
      <EntryActions
        entry={message}
        now={now}
        onReply={(target) => {
          lightTap();
          setReplyTo({ ...target, spaceKey: activeHostId });
        }}
      />
      {message.important || metadata ? (
        <View className="flex-row items-center gap-1.5">
          {message.important ? <Icon name="starFilled" size={12} color="warning" /> : null}
          <Txt className="text-xs text-ink-3" numberOfLines={1}>
            {metadata}
          </Txt>
        </View>
      ) : null}
    </View>
  );
};

const PendingRow = ({ capture }: { readonly capture: PendingCapture }) => (
  <View className="gap-2 px-4 py-3">
    {capture.text ? <Txt className="text-ink-2">{capture.text}</Txt> : null}
    {capture.images.length > 0 ? (
      <Txt className="text-sm text-ink-3">
        {capture.images.length === 1 ? "1 photo" : `${capture.images.length} photos`}
      </Txt>
    ) : null}
    {capture.state === "failed" ? (
      <View className="flex-row items-center gap-2">
        <Icon name="warning" size={14} color="danger" />
        <Txt className="flex-1 text-sm text-ink-2" numberOfLines={2}>
          {capture.error ?? "Nodex could not save this."}
        </Txt>
        <Button compact label="Retry" onPress={() => retryCapture(capture.captureId)} />
        <Button compact label="Discard" onPress={() => discardCapture(capture.captureId)} />
      </View>
    ) : (
      <View className="flex-row items-center gap-1.5">
        <Icon name="clock" size={12} color="ink-3" />
        <Txt className="text-xs text-ink-3">
          {capture.state === "sending" ? "Sending" : "Waiting for this Space"}
        </Txt>
      </View>
    )}
  </View>
);

/** The batch whose first shown member is this row. The Space lists a batch's members together. */
const batchStartingAt = (rows: readonly InboxRow[], index: number): InboxBatch | null => {
  const batch = rowBatch(rows[index]);
  return batch && rowBatch(rows[index - 1])?.id !== batch.id ? batch : null;
};

const rowBatch = (row: InboxRow | undefined): InboxBatch | null =>
  row?.type === "message" && row.message.rowKind === "intake" ? row.message.batch : null;

/** Follow-ups one change can finish: why they belong together, and the one chat that takes all. */
const BatchHeading = ({
  batch,
  entryId,
}: {
  readonly batch: InboxBatch;
  readonly entryId: string;
}) => {
  const decide = useDecide();
  const action = proposalAction(batch.action);
  const destination = proposalDestination(batch.action);
  return (
    <View className="gap-1.5 bg-surface-2 px-4 py-3">
      <View className="flex-row items-center gap-3">
        <View className="flex-1">
          <Txt accessibilityRole="header" className="font-semibold" numberOfLines={2}>
            {batch.name}
          </Txt>
          <Txt className="text-xs text-ink-3" numberOfLines={1}>
            {[
              batch.pageIds.length === 1 ? "1 follow-up" : `${batch.pageIds.length} follow-ups`,
              destination,
            ]
              .filter(Boolean)
              .join(" · ")}
          </Txt>
        </View>
        <Button
          compact
          icon={action.icon}
          label={action.label}
          onPress={() =>
            void decide(
              entryId,
              { type: "start_batch", batchId: batch.id, pageIds: batch.pageIds },
              "Started",
            )
          }
        />
      </View>
      {batch.rationale ? <Txt className="text-sm text-ink-2">{batch.rationale}</Txt> : null}
    </View>
  );
};

const Divider = () => <View className="mx-4 h-[0.5px] bg-line" />;

const rowKey = (row: InboxRow): string =>
  row.type === "message" ? inboxEntryKey(row.message) : row.capture.captureId;

/** The Inbox stream, newest at the bottom beside the Composer, as it reads on the desktop. */
export const InboxPane = ({ insets }: { readonly insets: ContentInsets }) => {
  const { scope } = useInboxScope();
  const filter = useHomeState((state) => state.filter);
  const capturesSent = useHomeState((state) => state.capturesSent);
  const inbox = useInbox(scope, filter);
  const now = useNow();
  const connection = useConnection();
  const { hosts, activeHostId } = useHosts();
  const renderItem = ({ item, index }: { item: InboxRow; index: number }) => {
    if (item.type === "pending") return <PendingRow capture={item.capture} />;
    const batch = filter === "follow_ups" ? batchStartingAt(inbox.rows, index) : null;
    const row = <MessageRow message={item.message} now={now} />;
    return batch ? (
      <>
        <BatchHeading batch={batch} entryId={item.message.id} />
        {row}
      </>
    ) : (
      row
    );
  };

  if (inbox.rows.length === 0) {
    if (inbox.loading) return <View className="flex-1" />;
    if (spaceUnreachable(connection.status)) {
      const name = hosts.find((host) => host.hostId === activeHostId)?.hostName ?? "this Space";
      return (
        <View className="flex-1" style={insetPadding(insets)}>
          <EmptyState
            icon="warning"
            title={`No access to ${name}`}
            detail="Link this phone again, or switch to another Space."
          />
        </View>
      );
    }
    return (
      <View className="flex-1" style={insetPadding(insets)}>
        {filter === "inbox" ? (
          <EmptyState icon="inbox" title="Nothing waiting" detail="Drop a thought here." />
        ) : filter === "follow_ups" ? (
          <EmptyState
            icon="queue"
            title="No follow-ups waiting"
            detail="What Agents notice while they work on something else waits here."
          />
        ) : filter === "snoozed" ? (
          <EmptyState icon="clock" title="Nothing set aside" />
        ) : (
          <EmptyState icon="history" title="Nothing handled yet" />
        )}
      </View>
    );
  }
  if (filter === "snoozed" || filter === "follow_ups") {
    return (
      <LegendList
        key={`${inboxScopeKey(scope)}:${filter}`}
        contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: insets.bottom + 8 }}
        contentInsetAdjustmentBehavior="never"
        data={inbox.rows}
        ItemSeparatorComponent={Divider}
        estimatedItemSize={120}
        keyboardShouldPersistTaps="handled"
        keyExtractor={rowKey}
        onEndReached={inbox.hasMore ? inbox.loadMore : undefined}
        onEndReachedThreshold={0.5}
        scrollIndicatorInsets={{ top: insets.top, bottom: insets.bottom }}
        renderItem={renderItem}
      />
    );
  }
  return (
    <BottomAnchoredList
      key={`${inboxScopeKey(scope)}:${filter}`}
      insets={insets}
      sentCount={capturesSent}
      data={inbox.rows}
      ItemSeparatorComponent={Divider}
      getItemType={(row) => row.type}
      keyExtractor={rowKey}
      onStartReached={inbox.hasMore ? inbox.loadMore : undefined}
      renderItem={renderItem}
    />
  );
};

/** A note in place of an action this phone cannot take, saying where it can. */
const ElsewhereLine = ({ text }: { readonly text: string }) => (
  <View className="flex-row items-center gap-1.5">
    <Icon name="laptop" size={14} color="ink-3" />
    <Txt className="flex-1 text-sm text-ink-3" numberOfLines={2}>
      {text}
    </Txt>
  </View>
);

const PROBLEM_FIX_LABELS = {
  retry: "Retry",
  reconnect: "Reconnect",
  open_card: "Open Page",
  open_automation: "Open Automation",
} as const;

/**
 * The same semantic actions appear in the stream and detail. A Turn's one decision leads; options
 * answer its question; Reply hands the words to the Composer, or to the chat where there is none.
 */
export const EntryActions = ({
  entry,
  now,
  onReply,
  onHandled,
}: {
  readonly entry: InboxEntry;
  readonly now: number;
  readonly onReply?: (target: ReplyTarget) => void;
  readonly onHandled?: () => void;
}) => {
  const navigation = useRootNavigation();
  const decide = useDecide();
  const changeSettlement = useChatSettlement();
  if (entry.rowKind === "intake" || entry.rowKind === "answer") return null;
  if (entry.rowKind === "problem") {
    const { problem } = entry;
    if (problem.capability.kind === "unavailable")
      return <ElsewhereLine text={problem.capability.reason} />;
    return (
      <View className="flex-row">
        <Button
          compact
          label={PROBLEM_FIX_LABELS[problem.fix]}
          onPress={() =>
            void decide(
              entry.id,
              { type: "problem_fix", problemId: problem.id, fix: problem.fix },
              "Trying again",
            )
          }
        />
      </View>
    );
  }
  const { episode, chatSessionId } = entry.turn;
  const view = turnActionView(entry);
  const openChat = chatSessionId
    ? () => navigation.navigate("Chat", { sessionId: chatSessionId })
    : null;
  const reply = view.reply
    ? () => (onReply ? onReply({ entryId: entry.id, episode, title: entry.title }) : openChat?.())
    : null;
  const deferred = isSetAside(entry.snooze, now);
  const actions = [
    view.settle && chatSessionId ? (
      <Button
        compact
        tone="accent"
        key="settle"
        icon="check"
        label="Settle"
        accessibilityLabel="Settle chat"
        onPress={async () => {
          const done = await changeSettlement(chatSessionId, {
            settled: true,
            turn: { pageId: entry.pageId, episode },
          });
          if (done) onHandled?.();
        }}
      />
    ) : null,
    view.accept ? (
      <Button
        key="accept"
        compact
        label="Accept"
        tone="primary"
        onPress={() => void decide(entry.id, { type: "turn_accept", episode }, "Accepted")}
      />
    ) : null,
    view.start ? (
      <Button
        key="start"
        compact
        label="Start"
        tone="primary"
        onPress={() => void decide(entry.id, { type: "turn_start", episode }, "Started")}
      />
    ) : null,
    // Approvals carry their exact request and options in the chat.
    view.reviewRequest && openChat ? (
      <Button key="approve" compact label="Review request" tone="primary" onPress={openChat} />
    ) : null,
    ...view.options.map((text) => (
      <Button
        key={`option:${text}`}
        compact
        label={text}
        onPress={() => void decide(entry.id, { type: "turn_reply", episode, text }, "Answered")}
      />
    )),
    reply ? (
      <Button compact tone="ghost" key="reply" icon="undo" label="Reply" onPress={reply} />
    ) : null,
    deferred ? (
      <Button
        compact
        key="return"
        icon="undo"
        label="Return to Inbox"
        onPress={() => void decide(entry.id, { type: "wake" }, "Back in the Inbox")}
      />
    ) : null,
    <Button
      compact
      tone="ghost"
      key="snoozed"
      icon="clock"
      label={deferred ? "Change time" : "Snooze"}
      onPress={() =>
        navigation.navigate("InboxSnoozePicker", {
          pageId: entry.pageId,
          untilWoken: chatSessionId !== null,
        })
      }
    />,
    view.markDone ? (
      <IconButton
        key="more"
        name="more"
        label="More actions"
        className="h-9 w-9"
        onPress={() =>
          showActions(entry.title, [
            {
              text: "Mark done",
              onPress: async () => {
                const done = await decide(
                  entry.id,
                  { type: "turn_accept", episode },
                  "Marked done",
                );
                if (done) onHandled?.();
              },
            },
          ])
        }
      />
    ) : null,
  ].filter(Boolean);
  if (actions.length === 0 && !entry.turn.deliveryError && !view.unavailableReason) return null;
  return (
    <View className="gap-1.5">
      {actions.length > 0 ? (
        <View className="flex-row flex-wrap items-center gap-1.5">{actions}</View>
      ) : null}
      {view.unavailableReason ? (
        <Txt className="text-sm text-ink-3">{view.unavailableReason}</Txt>
      ) : null}
      {entry.turn.deliveryError ? (
        <Txt className="text-xs text-danger">{entry.turn.deliveryError}</Txt>
      ) : null}
    </View>
  );
};
