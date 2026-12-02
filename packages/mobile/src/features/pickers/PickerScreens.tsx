import { ScrollView, View } from "react-native";

import { useRootNavigation, type ScreenProps } from "../../navigation/types";
import { useAgentCatalog, useNewChatPreferences, useProjects } from "../../runtime";
import { Icon } from "../../ui/icons";
import { Row, RowGroup, SectionLabel, Txt } from "../../ui/primitives";
import type { InboxChoice } from "../inbox/inbox-choices";
import { useInboxChoices } from "../inbox/use-inbox-choices";
import { effectiveAgentChoice, offeredEfforts } from "./agent-choice";
import { EffortPills } from "./EffortPills";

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
 * What a new chat runs on: a model and, above the models, how hard the chosen one reasons where it
 * offers a choice. Agents that can't run say why rather than disappearing.
 */
export const AgentPickerScreen = () => {
  const navigation = useRootNavigation();
  const { catalog, loading } = useAgentCatalog();
  const preferences = useNewChatPreferences();
  const effective = effectiveAgentChoice(catalog, preferences.agent);
  const efforts = offeredEfforts(catalog, effective);
  if (!catalog) {
    return (
      <PickerSurface>
        <Txt className="px-1 text-sm text-ink-3">
          {loading ? "Reading your Agents" : "Agents are shown once this Space is connected."}
        </Txt>
      </PickerSurface>
    );
  }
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
      {catalog.providers.map((provider) => (
        <View key={provider.instanceId}>
          <SectionLabel>{provider.label}</SectionLabel>
          {provider.unavailableReason ? (
            <Txt className="px-1 text-sm text-ink-3">{provider.unavailableReason}</Txt>
          ) : (
            <RowGroup>
              {provider.models.map((model) => (
                <Row
                  key={model.id}
                  label={model.label}
                  trailing={
                    effective?.providerInstanceId === provider.instanceId &&
                    effective.model === model.id ? (
                      <Selected />
                    ) : null
                  }
                  onPress={() => {
                    preferences.set({
                      agent: {
                        providerInstanceId: provider.instanceId,
                        model: model.id,
                        // An effort the person chose follows them to a model that offers it too.
                        reasoningEffort: preferences.agent?.reasoningEffort ?? null,
                      },
                    });
                    navigation.goBack();
                  }}
                />
              ))}
            </RowGroup>
          )}
        </View>
      ))}
    </PickerSurface>
  );
};
