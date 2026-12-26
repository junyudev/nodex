import { net } from "electron";
import { makeCalendarFeedRequest } from "../platform/electron/CalendarFeedNetwork";
import { layer } from "./CalendarFeeds";

/** Subscribed calendars asked through Chromium's network, so they follow the system's proxy. */
export const live = layer(
  makeCalendarFeedRequest((url, init) =>
    net.fetch(url, { ...init, bypassCustomProtocolHandlers: true }),
  ),
);
