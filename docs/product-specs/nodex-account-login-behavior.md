# Nodex Account Login Behavior

- Status: Active
- Last updated: 2026-11-09

## Scope

Desktop can optionally connect a local Profile to a Clerk identity from
the rail's account menu or Settings → Account. Local startup, content, backups,
export and local CLI operations remain independent of that connection. Codex,
Claude Code and other native Agent accounts keep their existing homes and authentication.

This document owns sign-in, identity display, refresh, encrypted persistence
and sign-out. The current identity is `(issuer, subject)`. The separate
[Nodex model access contract](nodex-account-and-subscription-behavior.md) owns
Clerk-token exchange, prepaid credit and managed execution. Signing in never
uploads or reassigns the Library.

Nodex Account is a product-specific identity. Other products on `jyu.app` do
not share its user pool or subscription access. Production identity is bound
to the stable issuer `https://clerk.nodex.jyu.app`; the browser account portal
uses `https://accounts.nodex.jyu.app`. Moving the issuer requires an explicit
identity migration rather than matching users by email. Domain roles and
build/runtime configuration belong in [Configuration](../CONFIGURATION.md#nodex-account).

## Account entry points

The control at the foot of the rail, named “Spaces and settings”, opens the
account menu beside the rail. Its first group switches and joins Spaces, as
[Team Spaces](team-space-behavior.md) describes. Below it, a remembered identity
opens Account settings, then Settings and **Feedback & community**, which remain
available in every account state, including an unconfigured or offline build.
Feedback & community opens beside the menu with [What's new](#whats-new), then,
below a separator, **Copy QQ group number**, with the number visible in the row
and a confirmation that says to search for it in QQ,
then the Nodex Discord server, which opens in the system browser so Discord can
take over. The account actions follow
the current connection: sign in, cancel the pending browser login, sign in
again, or sign out. These actions only affect the Nodex connection.

### What's new

What's new lists the three newest releases on a timeline: each row shows the
release's headline, the changelog's one-line summary of what people will care
about most in it, and its release day, and a final Full changelog row opens the
changelog page in the system browser. A headline cut short shows in full in a
tooltip. Choosing a release opens its notes in place: its version, headline and
day, then each kind of change, from Added to Security, with every entry's first
sentence set apart from its detail, and a link to the release on the changelog
page.

A filled accent dot marks a release published since the person last opened What's
new; other releases and Full changelog carry a ring. Opening What's new records
its releases as seen for the Profile, while the dots keep what was new until the
menu closes. The first time What's new opens, its releases become the baseline,
so nothing is marked new until the next release.

The website publishes the feed at `https://nodex.jyu.app/changelog.json` with
the changelog page: the twelve newest dated releases of `CHANGELOG.md`, each
with its headline, sections and entries. Entries may include a changelog
permalink and up to four captioned images with light and dark variants.
Every dated release in `CHANGELOG.md`
carries its headline on the line under its heading; the changelog page and
GitHub release notes lead with the same line. Main fetches and validates it, reuses a
read for five minutes and keeps the last good feed for the session when a later
read fails. The account menu starts the read when it opens. Placeholder rows hold
the timeline's place while it loads; without the feed, only Full changelog
remains. Release notes are published in English whatever the display language.

The menu and Account page use the same identity and avatar presentation. An
available HTTPS profile image is preferred; an unavailable image falls back to
initials and keeps retrying, at most a minute apart, so the picture returns once
the network or system proxy is ready. In the personal Space the control shows
this avatar, or the Nodex icon when no account identity is available; in a team
Space it shows that Space's avatar. Its tooltip names the Space, then the
account. A yellow dot marks an account that needs signing in again, unless the
team Space's availability dot takes its place.
Sign-out removes the prior identity from both surfaces. The menu supports keyboard navigation,
outside dismissal, Escape and focus restoration through the shared menu
primitive. Settings navigation preserves the Workbench return route.

Native Codex login and quota controls remain separate. Nodex credit and Top up
use the prepaid gateway authority described in the model access contract.

## Ownership and public Interface

The Profile-scoped Main `NodexAccount` Module owns the connection, generation,
pending browser login, refresh lane and observation stream within the existing
application Scope. Node and Electron Adapters own HTTP, the loopback listener,
OS browser handoff and encrypted filesystem access. Core owns no OAuth state.

Trusted top-level application renderers can read and observe a public snapshot,
start or cancel sign-in, refresh identity and sign out. They cannot choose an
issuer, supply a token, read a credential file or invoke arbitrary authenticated
requests. Snapshots contain a monotonic revision, configuration availability,
auth status, identity, connection availability, persistence mode and a bounded
error code. The avatar menu and Account settings share the same identity,
pending action and error state. Renderer owners reject older query and command
responses, including read failures, after a newer observation. Local status
reads, cancellation and sign-out remain callable while the renderer is offline.
Closing the menu or leaving Account settings does not cancel a browser login.

## Browser sign-in

Deployment configuration supplies a public OAuth client ID and HTTPS Clerk
issuer. Missing or invalid configuration leaves local work available. An
unconfigured Profile performs no identity discovery or login network request.
Packaged Desktop can use its bundled production configuration without a shell
environment. Unpackaged development requires an explicit runtime pair; a
runtime override replaces both values together.

Each attempt binds an ephemeral `127.0.0.1` listener, generates independent
state and an S256 PKCE verifier, and opens the system browser. The registered
redirect is `http://127.0.0.1/callback`; the actual request includes the random
port. Clerk hosts the authentication and consent screens. The desktop requests
`openid profile email offline_access` and never embeds a client secret.

Discovery must match the configured issuer. Token, user-info and revocation
requests stay on that origin, reject redirects, bound response size and time,
and never expose raw responses through IPC. The access token is verified by
Clerk's user-info endpoint before the identity is adopted. ID tokens are not
used as authorization evidence. Model access requires a separate server-side
Clerk-token exchange; a local identity snapshot cannot authorize spending.

The callback accepts only the expected method, host, path, state and one code.
Malformed or unrelated callbacks do not consume a valid attempt. Its response
only acknowledges receipt; successful token exchange and identity verification
are reflected in Desktop. Cancellation, timeout and Scope closure release the
listener. Newly issued credentials remain owned by the attempt until Main
adopts them under the matching generation; abandoned credentials receive
bounded revocation cleanup.

## Persistence, refresh and sign-out

Main uses the existing `SecretEncryption` Adapter to persist credentials under
the selected Profile's private `account` directory. Encryption must be
available; Linux `basic_text` is rejected. The regular credential file is
written atomically with restrictive permissions and bound to Profile path,
issuer and OAuth client. Credentials never enter content storage, provider
homes, backups, exports, diagnostics or renderer snapshots. When secure
persistence is unavailable, the connection is memory-only and the UI makes
that limitation visible.

One refresh lane serves all windows. A remembered identity can be displayed
while verification is unavailable. Network failure preserves that remembered
identity without asserting current access; invalid grants require sign-in.
If token rotation succeeds before a temporary user-info outage, Main retains
the replacement credentials with the remembered identity and marks the
connection unavailable until a later identity verification succeeds.
Refresh may update the same subject's display data, but never adopt a different
subject. Responses from a retired generation cannot publish or persist a new
connection.

Sign-out retires the generation, cancels a pending attempt, removes local
credentials and requests revocation of the captured OAuth grant. Browser
sessions and other Profiles are separate. A failed local removal or remote
revocation remains visible; offline sign-out cannot guarantee remote
revocation. Credential cleanup is bounded, and the app never signs a person
back in merely to present a replacement session during logout.

## Verification boundaries

Focused Main tests prove lifecycle, cancellation and stale-result behavior.
Platform tests exercise real loopback HTTP, PKCE, endpoint validation,
encrypted persistence and abandoned-token cleanup. Renderer tests prove
observation ordering and user actions without leaking tokens.

Electron E2E tests use a fresh Profile and a controlled OAuth server through
the actual Main/preload/renderer path. The HTTP fixture is available only in
unpackaged test mode. Native credential bytes and seeded local content must
remain unchanged across sign-in, refresh, restart, cancellation and sign-out.
An explicit live test separately exercises the configured Clerk development
instance with a synthetic test identity and produces review evidence without
credentials or private user content.

Production acceptance additionally requires verified DNS and TLS, the production
public client and a real browser sign-in through a packaged Desktop build.
Verify refresh, restart and sign-out against that same issuer/client pair.
Development evidence and successful build configuration do not establish
production acceptance or enable subscription purchases.
