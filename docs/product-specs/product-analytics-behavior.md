# Product Analytics Behavior

Nodex reports anonymous facts about how it is used so we can tell how many people use it and which
parts work. This document is the contract for what is sent, when, and how a person controls it. The
decision is recorded in [ADR 0077](../adr/0077-anonymous-product-analytics.md).

## What a person sees

The first launch shows a notice at the bottom corner of the window: Nodex shares anonymous usage and
crash data, never prompts, code or files. **Got it** dismisses it. **Manage** dismisses it and opens
Settings → General → Privacy. It appears once per Profile, and not at all when nothing is being
shared.

Settings → General → Privacy has three switches:

| Setting               | Default | Applies                                   |
| --------------------- | ------- | ----------------------------------------- |
| Share crash reports   | On      | After restart                             |
| Share session replays | Off     | After restart; requires crash reports     |
| Share usage analytics | On      | Immediately; off discards anything unsent |

**See what is sent** lists the random ID, the fields every event carries, and each event waiting or
sent since launch. A switch that cannot take effect says why: an environment variable manages it,
`DO_NOT_TRACK` is set, the computer is running CI, or this is a development build.

## When events leave the computer

- Nothing is sent until the notice has been acknowledged or has been on screen for one minute, so a
  person who turns analytics off first sends nothing at all.
- Events wait in a bounded local outbox: at most 1,000 events and 14 days. They are delivered after
  two minutes or 25 events, and once more on quit.
- A network failure or transient service error keeps the events and retries with growing delays. A
  rejected batch is dropped. Analytics failures are never shown and never affect the app.
- While usage analytics is off nothing is sent, and waiting events are discarded. That includes
  events an earlier launch left behind when analytics is off by the next launch, for example
  because `DO_NOT_TRACK` was set in between.
- Development builds, CI and `DO_NOT_TRACK` send nothing and create no analytics state.
  `NODEX_TELEMETRY_ENABLED` overrides all of these, in either direction.

## What is sent

Every event carries a random installation ID, the app version, release channel, operating system,
processor architecture and language. The ID is created on this computer, belongs to one Profile, and
is not connected to a Nodex account.

| Event                                                                                                               | Meaning                                                                  | Fields                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `installation_created`                                                                                              | First active launch on a Profile                                         | `profile`: `new` or `existing`                                                                             |
| `app_launched`                                                                                                      | Each launch                                                              | `launch`: `first`, `updated` or `returning`                                                                |
| `app_active`                                                                                                        | First window focus of a UTC day                                          |                                                                                                            |
| `thread_started`                                                                                                    | A new conversation, on any Agent. Imported history is excluded           | `provider`, `model`, `source`, `actor`, `host`                                                             |
| `thread_branched`                                                                                                   | A subagent, fork or side chat                                            | `kind`, plus the fields of `thread_started`                                                                |
| `turn_completed`                                                                                                    | A provider turn ended. Value: duration in ms                             | `provider`, `model`, `status`, `effort`, `runtime_mode`, `interaction_mode`, `has_subagents`, token counts |
| `message_delivery_accepted`                                                                                         | A local Runtime Agent accepted a person's message                        | Agent driver, queue status, and phase durations                                                            |
| `turn_first_response`                                                                                               | Remote hosts: sending a message to the first visible response. Value: ms | `outcome`, `reason`, `submission_kind`, `response_runtime`, `thread_kind`                                  |
| `thread_opened`                                                                                                     | Remote hosts: opening a Thread. Value: ms                                | `outcome`, `reason`, `thread_kind`, `thread_state`                                                         |
| `feature_used`                                                                                                      | A surface a person looked at in a window session, once each              | `feature`                                                                                                  |
| `composer_prediction_interaction`, `composer_prediction_submitted`                                                  | Use of composer predictions                                              | `action`, `accepted`, `edited`, `trigger`, `model`                                                         |
| `thread_message_navigation`                                                                                         | Jumping to a message                                                     | `ordinal`, `item_count`                                                                                    |
| `readback`                                                                                                          | A Readback appearing, being stopped from or leaving its window           | `action`                                                                                                   |
| `image_view`, `image_edit_entered`, `image_edit_submitted`, `image_edit_submit_outcome`, `image_editor_pin_outcome` | Use of the image editor                                                  | Counts and closed labels                                                                                   |

`src/shared/product-analytics/catalog.ts` is the executable source of truth; anything it does not
describe is discarded in Main. Prompts, responses, code, titles, file names and paths have no field.
`model` is a public model name, and any other value is reported as `other`.

The delivery event includes `provider`, `queued`, `admission_to_claim_ms`,
`claim_to_provider_ms`, `provider_acceptance_ms`, and `admission_to_accepted_ms`.
The optional `baseline_ms`, `prepare_ms`, and `session_ms` phases can overlap.
Steering has no turn startup phases. The optional `native_start` is `warm`,
`prewarmed` or `cold` when available. Durations are rounded monotonic milliseconds.
A sample requires durable Member admission and provider acceptance observed by the
same Runtime process.

## Website and distribution

The website counts page views (`landing_viewed` with `page`) and clicks on download links or the
Homebrew copy button (`landing_download_clicked` with `target`). Download links are installers, app
listings and GitHub Releases; opening the download page counts only as a page view.

Both events carry the same `source` for the current page load. The website uses the first valid
`utm_source` or `ref` campaign label, in that order. Labels are trimmed and lowercased and must be
1–64 characters from `[a-z0-9._-]`. Otherwise it uses the HTTP or HTTPS referrer's hostname with
`www.` removed. Navigation from the website's own hostname is `internal`, and a missing or
unusable referrer is `direct`. Only the referrer's hostname is sent. A random ID lasts one page load.
Analytics sets no cookies, stores no identifier in the browser, and sends nothing when the browser
signals Do Not Track or Global Privacy Control.

An automatic homepage language redirect counts only the destination page, which keeps the source of
the original visit. The site stores explicit language choices locally for navigation without
including them in analytics.

The daily `Distribution Metrics` workflow reports `distribution_downloads` by release `tag`,
`channel`, `platform`, `kind`, and `source`. `github` measures the change in GitHub Release asset
counters since the previous snapshot. `cloudflare` measures requests for installers and update
archives under `releases/<tag>/` and `nightly/<tag>/` on `dl.nodex.jyu.app` in the previous UTC day.
The bucket's Windows EXE counts as an installer, including when the updater fetches it. On GitHub
the installer alias and versioned update EXE retain their separate kinds.

Cloudflare uses adaptively sampled counts of client GET requests with HTTP 200 to estimate
whole-object downloads. HEAD probes, HTTP 206 ranges, and the website's `/dl/<target>` redirects are
excluded. Resumed transfers made entirely of range requests are therefore omitted, and HTTP 200
alone cannot confirm that a client received every byte. Download counts include CI and repeat
fetches.

`update_feed_requests` counts appcast requests on `nodex.jyu.app` in the same UTC window. The workflow
records each completed Cloudflare window after delivery so same-day reruns skip it.
`installation_created` with `profile=new` measures new installs. Website and distribution events
use a stable ID and are excluded from active-installation counts.

## Reading the numbers

The **Nodex Product Health** Statsig dashboard is defined in `scripts/analytics/product-dashboard.ts`.

| Question                                                 | Where                                                                  |
| -------------------------------------------------------- | ---------------------------------------------------------------------- |
| How many installs?                                       | New installations                                                      |
| Daily, weekly, monthly active?                           | Active installations                                                   |
| Conversations per day?                                   | Conversations started (`thread_started`), by Agent                     |
| Do new installs get going?                               | Activation: `installation_created`, `thread_started`, `turn_completed` |
| Where do website visits come from?                       | Website visits by source                                               |
| Which sources lead to download actions on the same page? | Download intent by source                                              |
| Do they come back?                                       | Statsig's built-in Product Growth dashboard                            |

    python3 notes.local/secrets/use.py run statsig.console -- vp run analytics:provision
    python3 notes.local/secrets/use.py run statsig.console -- vp run analytics:report --out /tmp/report.txt

    python3 notes.local/secrets/use.py run statsig.console -- vp run analytics:snapshot --out /tmp/snapshot.json --self <id,id,...>

`analytics:snapshot` writes one JSON document for scheduled reviews: the website, distribution,
per-installation activity from raw production events, and GitHub stars and traffic, by UTC day
for the last 14 completed days plus today (marked `partial`). Pass your own installation IDs with
`--self` so that `product.external` counts only other people:

- An installation is **active** on a day with `app_active`, **activated** on a day with a completed
  turn, and **returning** when it is active after the day it was created.
- **Entrances** are page views whose `source` is not `internal`.
- GitHub keeps traffic for 14 days, and its popular referrers and paths are 14-day totals.
- `sources` reports each read as `ok` or an error, and marks `truncated` when a limit may hide
  data. A failed read leaves its section `null` rather than zero, so check `sources` before
  reading a drop as real.

Snapshots contain installation IDs; keep them on your computer.

Changing what is reported means changing the catalog, this table and the website privacy page together.
