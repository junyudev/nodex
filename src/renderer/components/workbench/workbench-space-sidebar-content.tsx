import { useMoveLibraryRoot } from "@/lib/library-root-moves";
import { SidebarPagesSection, type SidebarPagesSectionProps } from "./sidebar-pages-section";
import { SidebarReorderDndProvider } from "./sidebar-reorder-dnd";

/** Library roots share the sidebar's existing gesture controller and Library mutation boundary. */
export function WorkbenchSpaceSidebarContent(props: SidebarPagesSectionProps) {
  const moveLibraryRoot = useMoveLibraryRoot();
  return (
    <SidebarReorderDndProvider
      onLibraryMove={({ resource, parent }) => moveLibraryRoot({ ...resource, parent })}
    >
      <SidebarPagesSection {...props} />
    </SidebarReorderDndProvider>
  );
}
