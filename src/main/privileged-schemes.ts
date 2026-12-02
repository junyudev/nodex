import { protocol } from "electron";
import { APP_PROTOCOL_SCHEME } from "../shared/app-protocol";
import {
  MCP_APP_LOCAL_SANDBOX_SCHEME,
  MCP_APP_SANDBOX_SCHEME,
} from "../shared/mcp-app/mcp-app-schemes";

import { PAGE_FILE_HTML_SCHEME } from "../shared/page-file-html";

type PrivilegedSchemeRegistrar = (schemes: Electron.CustomScheme[]) => void;

export function registerNodexPrivilegedSchemes(
  register: PrivilegedSchemeRegistrar = (schemes) => {
    protocol.registerSchemesAsPrivileged(schemes);
  },
): void {
  register([
    {
      scheme: PAGE_FILE_HTML_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
    },
    {
      scheme: APP_PROTOCOL_SCHEME,
      // The renderer's scripts compile from V8's on-disk cache once they have run before.
      privileges: {
        codeCache: true,
        corsEnabled: true,
        secure: true,
        standard: true,
        stream: true,
        supportFetchAPI: true,
      },
    },
    {
      scheme: MCP_APP_LOCAL_SANDBOX_SCHEME,
      privileges: { standard: true, secure: true },
    },
    {
      scheme: MCP_APP_SANDBOX_SCHEME,
      privileges: {
        allowServiceWorkers: true,
        corsEnabled: true,
        secure: true,
        standard: true,
        stream: true,
        supportFetchAPI: true,
      },
    },
  ]);
}
