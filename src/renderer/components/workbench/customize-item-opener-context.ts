import { createContext } from "react";
import type { OpenCustomizeItem } from "@/features/plugins/customize-navigation";

/** Opens a resource in Customize from an arbitrary Workbench surface. */
export const CustomizeItemOpenerContext = createContext<OpenCustomizeItem | null>(null);
