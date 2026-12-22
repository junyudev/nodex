import type { AgentCatalog } from "@nodex/mobile-protocol";
import { ScrollView, View } from "react-native";

import { useRootNavigation, type ScreenProps } from "../../navigation/types";
import { useAgentCatalog, useChat, useNewChatPreferences, useProjects } from "../../runtime";
import { cn } from "../../ui/cn";
import { Icon } from "../../ui/icons";
import { Row, RowGroup, SectionLabel, Txt } from "../../ui/primitives";
import type { InboxChoice } from "../inbox/inbox-choices";
import { useInboxChoices } from "../inbox/use-inbox-choices";
import {
  effectiveAgentChoice,
  offeredEfforts,
  sameModel,
  type AgentModelChoice,
} from "./agent-choice";
import { EffortPills } from "./EffortPills";
import { useChatAgent } from "./use-chat-agent";

const Selected = () => <Icon name="check" color="accent" />;

const Count = ({ value }: { readonly value: number }) =>
  value > 0 ? <Txt className="text-sm text-ink-3">{value}</Txt> : null;

const PickerSurface = ({ children }: { readonly children: React.ReactNode }) => (
  <ScrollView
    className="flex-1"
    contentContainerClassName="gap-5 px-4 pb-8 pt-7"
    contentInsetAdjustmentBehavior="automatic"
  >
    {children}
  </ScrollView>
);

/** Which Inbox the stream shows and the Composer sends to, chosen without leaving the words. */
export const ScopePickerScreen = () => {
  const navigation = useRootNavigation();
  const { library, projects, choose } = useInboxChoices();
  const row = (choice: InboxChoice) => (
    <Row
      key={choice.key}
      icon={choice.icon}
      label={choice.label}
      trailing={choice.selected ? <Selected /> : <Count value={choice.count} />}
      onPress={() => {
        choose(choice.scope);
        navigation.goBack();
      }}
    />
  );
  return (
    <PickerSurface>
      <RowGroup>{row(library)}</RowGroup>
      {projects.length > 0 ? (
        <View>
          <SectionLabel>Projects</SectionLabel>
          <RowGroup>{projects.map(row)}</RowGroup>
        </View>
      ) : null}
    </PickerSurface>
  );
};

/** Where a new chat runs: its Project, and the checkout or a fresh worktree. */
export const ProjectPickerScreen = ({ route }: ScreenProps<"ProjectPicker">) => {
  const forMessage = route.params?.forMessage;
  const projectOnly = forMessage !== undefined || route.params?.projectOnly === true;
  const navigation = useRootNavigation();
  const { projects } = useProjects();
  const preferences = useNewChatPreferences();
  const current = projects.find((project) => project.id === preferences.projectId);
  const selected = forMessage ? forMessage.projectId : preferences.projectId;
  // A message's chat is chosen on its own screen, for that message alone.
  const chooseForMessage = (pageId: string, projectId: string | null) =>
    navigation.popTo("Message", { pageId, projectId }, { merge: true });
  return (
    <PickerSurface>
      <RowGroup>
        <Row
          icon="noProject"
          label="No project"
          detail="A chat that isn't about any folder"
          trailing={selected === null ? <Selected /> : null}
          onPress={() => {
            if (forMessage) return chooseForMessage(forMessage.pageId, null);
            preferences.set({ projectId: null, location: "local" });
            navigation.goBack();
          }}
        />
        {projects.map((project) => (
          <Row
            key={project.id}
            icon="folder"
            label={project.name}
            trailing={selected === project.id ? <Selected /> : null}
            onPress={() => {
              if (forMessage) return chooseForMessage(forMessage.pageId, project.id);
              preferences.set({
                projectId: project.id,
                ...(project.supportsWorktree ? {} : { location: "local" as const }),
              });
              // One with a choice of where to run stays open, to offer it just below.
              if (projectOnly || !project.supportsWorktree) navigation.goBack();
            }}
          />
        ))}
      </RowGroup>
      {!projectOnly && current?.supportsWorktree ? (
        <View>
          <SectionLabel>Runs in</SectionLabel>
          <RowGroup>
            <Row
              icon="folder"
              label="Local checkout"
              trailing={preferences.location === "local" ? <Selected /> : null}
              onPress={() => {
                preferences.set({ location: "local" });
                navigation.goBack();
              }}
            />
            <Row
              icon="worktree"
              label="New worktree"
              detail="Keeps this chat's changes apart from your checkout"
              trailing={preferences.location === "worktree" ? <Selected /> : null}
              onPress={() => {
                preferences.set({ location: "worktree" });
                navigation.goBack();
              }}
            />
          </RowGroup>
        </View>
      ) : null}
    </PickerSurface>
  );
};

/**
 * Every Agent's models. One that can't run, or that this chat can't move to, says why rather than
 * disappearing.
 */
const AgentModels = ({
  catalog,
  selected,
  own = null,
  refusal,
  onChoose,
}: {
  readonly catalog: AgentCatalog;
  readonly selected: AgentModelChoice | null;
  /** What the chat runs on now. Going back to it asks nothing of its host, so it stays open. */
  readonly own?: AgentModelChoice | null;
  /** Why an Agent's models, other than those two, can't be chosen here. */
  readonly refusal?: (providerInstanceId: string) => string | null;
  readonly onChoose: (model: AgentModelChoice) => void;
}) =>
  catalog.providers.map((provider) => {
    const refused = refusal?.(provider.instanceId) ?? null;
    const reason = provider.unavailableReason ?? refused;
    return (
      <View key={provider.instanceId}>
        <SectionLabel>{provider.label}</SectionLabel>
        {reason ? (
          <Txt className={cn("px-1 text-sm text-ink-3", !provider.unavailableReason && "pb-2")}>
            {reason}
          </Txt>
        ) : null}
        {provider.unavailableReason ? null : (
          <RowGroup>
            {provider.models.map((model) => {
              const choice = { providerInstanceId: provider.instanceId, model: model.id };
              const chosen = selected !== null && sameModel(choice, selected);
              const disabled =
                refused !== null && !chosen && !(own !== null && sameModel(choice, own));
              return (
                <Row
                  key={model.id}
                  label={model.label}
                  accessibilityState={{ selected: chosen, disabled }}
                  className={disabled ? "opacity-40" : undefined}
                  disabled={disabled}
                  trailing={chosen ? <Selected /> : null}
                  onPress={() => onChoose(choice)}
                />
              );
            })}
          </RowGroup>
        )}
      </View>
    );
  });

const AgentsPending = ({ loading }: { readonly loading: boolean }) => (
  <PickerSurface>
    <Txt className="px-1 text-sm text-ink-3">
      {loading ? "Reading your Agents" : "Agents are shown once this Space is connected."}
    </Txt>
  </PickerSurface>
);

/**
 * What a new chat runs on: a model and, above the models, how hard the chosen one reasons where it
 * offers a choice.
 */
export const AgentPickerScreen = () => {
  const navigation = useRootNavigation();
  const { catalog, loading } = useAgentCatalog();
  const preferences = useNewChatPreferences();
  const effective = effectiveAgentChoice(catalog, preferences.agent);
  const efforts = offeredEfforts(catalog, effective);
  if (!catalog) return <AgentsPending loading={loading} />;
  return (
    <PickerSurface>
      {effective && efforts.length > 0 ? (
        <View>
          <SectionLabel>Reasoning effort</SectionLabel>
          <EffortPills
            efforts={efforts}
            selected={effective.reasoningEffort}
            onChoose={(reasoningEffort) => {
              preferences.set({ agent: { ...effective, reasoningEffort } });
              navigation.goBack();
            }}
          />
        </View>
      ) : null}
      <AgentModels
        catalog={catalog}
        selected={effective}
        onChoose={(model) => {
          preferences.set({
            // An effort the person chose follows them to a model that offers it too.
            agent: { ...model, reasoningEffort: preferences.agent?.reasoningEffort ?? null },
          });
          navigation.goBack();
        }}
      />
    </PickerSurface>
  );
};

/** Which model an open chat continues on from its next message; its effort is beside it there. */
export const ChatModelPickerScreen = ({ route }: ScreenProps<"ChatModelPicker">) => {
  const { sessionId } = route.params;
  const navigation = useRootNavigation();
  const { chat } = useChat(sessionId);
  const { catalog, loading, next, switching, pickModel } = useChatAgent(
    sessionId,
    chat?.state ?? null,
  );
  const own = chat?.state.agent ?? null;
  if (!catalog) return <AgentsPending loading={loading} />;
  return (
    <PickerSurface>
      <AgentModels
        catalog={catalog}
        selected={next}
        own={own}
        refusal={(instanceId) =>
          (instanceId === own?.providerInstanceId
            ? switching?.otherModelReason
            : switching?.otherAgentReason) ?? null
        }
        onChoose={(model) => {
          pickModel(model);
          navigation.goBack();
        }}
      />
    </PickerSurface>
  );
};
