export const isVisualizationSandbox = (subdomain: string) =>
  /^codex-inline-visualization-[0-9a-f]{16}$/.test(subdomain);

export const visualizationResources = [
  "blob:",
  "data:",
  "https://persistent.oaistatic.com/plugins/visualize/charts/",
  "https://cdnjs.cloudflare.com",
  "https://cdn.jsdelivr.net",
  "https://esm.sh",
  "https://fonts.bunny.net",
  "https://fonts.googleapis.com",
  "https://fonts.gstatic.com",
  "https://unpkg.com",
];

const resources = visualizationResources.join(" ");
export const visualizationPolicy = [
  "default-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
  "connect-src blob: data:",
  "frame-src 'none'",
  ...["img", "media", "font"].map((kind) => `${kind}-src ${resources}`),
  `script-src 'unsafe-inline' ${resources}`,
  `style-src 'unsafe-inline' ${resources}`,
].join("; ");

export const RESPONSE_ACTIONS = [
  "callTool",
  "openExternal",
  "requestDisplayMode",
  "sendFollowUpMessage",
  "updateWidgetState",
] as const;
