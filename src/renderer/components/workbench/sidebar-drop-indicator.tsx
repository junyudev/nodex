import { cn } from "@/lib/utils";

export function SidebarDropIndicator() {
  return (
    <div
      aria-hidden
      className="relative h-0 pointer-events-none before:absolute before:top-[-1px] before:right-2 before:left-2 before:h-0.5 before:rounded-full before:bg-token-text-link-foreground before:content-[''] after:absolute after:top-[-4px] after:left-1 after:size-2 after:rounded-full after:border-2 after:border-token-text-link-foreground after:bg-token-side-bar-background after:content-['']"
      role="presentation"
    />
  );
}

/**
 * The insertion rail against one tile of a grid, on the side the drop lands. While the tiles stack
 * in one column it runs across the tile's top or bottom edge, as it does between rows; once they
 * sit side by side, from the same container width the tile grid's second column appears, it
 * stands upright in the gap beside the tile, its dot at the top.
 */
export function SidebarTileDropIndicator({ edge }: { edge: "start" | "end" }) {
  return (
    <>
      <div
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-x-0 @min-[13.75rem]:hidden",
          edge === "start" ? "top-0" : "bottom-0",
        )}
        role="presentation"
      >
        <SidebarDropIndicator />
      </div>
      <div
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-y-1 hidden w-0 @min-[13.75rem]:block before:absolute before:inset-y-0 before:-left-px before:w-0.5 before:rounded-full before:bg-token-text-link-foreground before:content-[''] after:absolute after:-top-1 after:-left-1 after:size-2 after:rounded-full after:border-2 after:border-token-text-link-foreground after:bg-token-side-bar-background after:content-['']",
          edge === "start" ? "-start-1" : "-end-1",
        )}
        role="presentation"
      />
    </>
  );
}
