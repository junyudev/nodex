import { useIntl } from "@/lib/i18n";
import type { ReactNode } from "react";
import { CheckmarkIcon, DownloadIcon } from "@/components/shared/icons";
import { TrashIcon } from "@/components/shared/icons/customize-action-icons";
import { NodexButton } from "@/components/ui/button";
import { NodexSegmentedControl } from "@/components/ui/segmented-control";
import { NodexTooltip } from "@/components/ui/tooltip";
import {
  cancelMiniPetInstall,
  chooseMiniPet,
  installMiniPet,
  installMiniPetFromFile,
  removeMiniPet,
  setMiniLook,
  useMiniPetLibrary,
} from "@/features/mini/pet/mini-pet-library";
import { cn } from "@/lib/utils";
import type {
  MiniLook,
  MiniPetCatalogEntry,
  MiniPetLibrary,
  MiniPetSummary,
} from "../../../shared/mini-pet";
import { NodexSettingsAddRow, NodexSettingsRow } from "../ui/settings";
import { settingsMessages } from "./workbench-settings-search-catalog";

/**
 * What stands at Mini's base: the dock, or a Pet. Pets are not part of Nodex; they are offered
 * here to download, each credited to who made the character, or installed from a file.
 */
export function MiniPetSettingRows() {
  const intl = useIntl();
  const { library } = useMiniPetLibrary();
  const label = intl.formatMessage(settingsMessages.generalMiniLook);
  const look = library?.look ?? "dock";
  return (
    <>
      <NodexSettingsRow
        variant="nested"
        label={label}
        description={intl.formatMessage(settingsMessages.generalMiniLookDescription)}
      >
        <NodexSegmentedControl<MiniLook>
          ariaLabel={label}
          disabled={!library}
          value={look}
          onChange={(next) => void setMiniLook(next)}
          options={[
            {
              value: "dock",
              label: intl.formatMessage({ id: "settings.mini.look.dock", defaultMessage: "Dock" }),
            },
            {
              value: "pet",
              label: intl.formatMessage({ id: "settings.mini.look.pet", defaultMessage: "Pet" }),
            },
          ]}
        />
      </NodexSettingsRow>
      {library && look === "pet" ? <PetList library={library} /> : null}
    </>
  );
}

function PetList({ library }: { readonly library: MiniPetLibrary }) {
  const intl = useIntl();
  const { install } = library;
  const empty = library.installed.length === 0 && library.available.length === 0;
  const use = async (id: string) => {
    await installMiniPet(id);
    // The first Pet someone gets is the one they meant to see.
    if (library.petId === null) await chooseMiniPet(id);
  };
  return (
    <div className="flex flex-col ps-4">
      {library.installed.map((pet) => (
        <PetRow key={pet.id} pet={pet}>
          {library.petId === pet.id ? (
            <span className="inline-flex items-center gap-1 text-sm text-token-text-secondary">
              <CheckmarkIcon className="icon-2xs" />
              {intl.formatMessage({ id: "settings.mini.pet.inUse", defaultMessage: "In use" })}
            </span>
          ) : (
            <NodexButton size="sm" variant="secondary" onClick={() => void chooseMiniPet(pet.id)}>
              {intl.formatMessage({ id: "settings.mini.pet.use", defaultMessage: "Use" })}
            </NodexButton>
          )}
          <NodexTooltip
            tooltipContent={intl.formatMessage({
              id: "settings.mini.pet.remove",
              defaultMessage: "Remove",
            })}
          >
            <NodexButton
              size="icon-sm"
              variant="ghostSecondary"
              aria-label={intl.formatMessage(
                { id: "settings.mini.pet.removeNamed", defaultMessage: "Remove {name}" },
                { name: pet.name },
              )}
              onClick={() => void removeMiniPet(pet.id)}
            >
              <TrashIcon className="icon-xs" />
            </NodexButton>
          </NodexTooltip>
        </PetRow>
      ))}
      {library.available.map((pet) => (
        <PetRow key={pet.id} pet={pet}>
          {install?.kind === "downloading" && install.id === pet.id ? (
            <>
              <span className="text-sm text-token-text-secondary tabular-nums">
                {intl.formatMessage(
                  { id: "settings.mini.pet.downloading", defaultMessage: "Downloading {percent}" },
                  {
                    percent: intl.formatNumber(
                      install.total > 0 ? install.received / install.total : 0,
                      { style: "percent" },
                    ),
                  },
                )}
              </span>
              <NodexButton
                size="sm"
                variant="ghostSecondary"
                onClick={() => void cancelMiniPetInstall()}
              >
                {intl.formatMessage({ id: "settings.mini.pet.cancel", defaultMessage: "Cancel" })}
              </NodexButton>
            </>
          ) : (
            <NodexButton
              size="sm"
              variant="secondary"
              disabled={install?.kind === "downloading"}
              onClick={() => void use(pet.id)}
            >
              <DownloadIcon className="icon-2xs" />
              {intl.formatMessage(
                { id: "settings.mini.pet.download", defaultMessage: "Download · {size}" },
                { size: formatBytes(intl, pet.bytes) },
              )}
            </NodexButton>
          )}
        </PetRow>
      ))}
      {empty && !library.catalogError ? (
        <p className="py-2 text-sm text-token-text-secondary">
          {intl.formatMessage({
            id: "settings.mini.pet.none",
            defaultMessage: "No Pets to download yet. Install one from a file.",
          })}
        </p>
      ) : null}
      {install?.kind === "failed" ? <Notice tone="danger">{install.reason}</Notice> : null}
      {library.catalogError ? (
        <Notice>
          {intl.formatMessage(
            {
              id: "settings.mini.pet.catalogError",
              defaultMessage: "Pets to download could not be loaded: {reason}",
            },
            { reason: library.catalogError },
          )}
        </Notice>
      ) : null}
      <NodexSettingsAddRow
        label={intl.formatMessage({
          id: "settings.mini.pet.installFile",
          defaultMessage: "Install from a file…",
        })}
        disabled={install?.kind === "downloading"}
        onClick={() => void installMiniPetFromFile()}
      />
    </div>
  );
}

/** One Pet: a still of her, her name, and who made the character and on what terms. */
function PetRow({
  pet,
  children,
}: {
  readonly pet: MiniPetSummary | MiniPetCatalogEntry;
  readonly children: ReactNode;
}) {
  const { credit } = pet;
  return (
    <div className="flex min-h-14 items-center gap-3 py-1.5">
      <span className="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-token-foreground/[0.05]">
        {pet.preview ? <img src={pet.preview} alt="" className="size-full object-contain" /> : null}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-sm font-medium text-token-text-primary">{pet.name}</span>
        <span className="truncate text-xs text-token-text-secondary">
          {credit.author}
          {credit.source ? " · " : null}
          {credit.source && credit.sourceUrl ? (
            <a
              href={credit.sourceUrl}
              target="_blank"
              rel="noreferrer"
              className="underline decoration-token-text-secondary/40 underline-offset-2 hover:text-token-text-primary"
            >
              {credit.source}
            </a>
          ) : (
            credit.source
          )}
          {` · ${credit.license}`}
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-1">{children}</span>
    </div>
  );
}

function Notice({
  tone = "muted",
  children,
}: {
  readonly tone?: "muted" | "danger";
  readonly children: ReactNode;
}) {
  return (
    <p
      className={cn(
        "py-1 text-xs",
        tone === "danger" ? "text-danger" : "text-token-text-secondary",
      )}
    >
      {children}
    </p>
  );
}

function formatBytes(intl: ReturnType<typeof useIntl>, bytes: number): string {
  return intl.formatNumber(bytes / 1024 / 1024, {
    style: "unit",
    unit: "megabyte",
    maximumFractionDigits: 1,
  });
}
