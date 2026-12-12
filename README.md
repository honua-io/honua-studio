> [!WARNING]
> **Deprecated & Archived (Superseded by Platform ADR-0081)**
>
> `honua-studio` is retired and archived. Custom spatial applications, maps, and dashboards are now authored directly with compile-gated **Honua SDK Skills** (`@honua/sdk` + `@honua/ui` for TypeScript/JavaScript, plus the .NET, Python, and Mobile SDK skill sets) rather than a closed-vocabulary visual/AI app builder.
>
> Native layer, service, canonical style, static/rendered map, and hosted content publication workflows remain active on **Honua Server** and **Honua Console** (`/api/v1/admin/layers`, `/api/v1/admin/services`, `/ogc/styles`, `/ogc/maps`, `/api/v1/console/content`, `/api/v1/console/publications`, and Honua Server's data, publishing, styling, and operations MCP tools).
>
> See Platform ADR-0081 in `honua-server` (`docs/internal/contributor/adr/0081-supersede-studio-skills-primary-agent-sdk.md`) for full architectural context.

# Honua Studio editor runtime

**The embedded Map and App editor for Honua Console.**

This repository currently supplies Console's reusable map, styling, app, and
Processes editing runtime. Console owns product navigation, authentication,
Environment context, and the one shared conversation. Visual edits and agent
commands operate on the same authorized draft and revision; ordinary creative
editing does not require a generate/approve/handoff workflow. Publication and
other governed operations remain explicit actions.

The standalone shell and embed harnesses are compatibility and development
surfaces, not a separate product. Repository consolidation is still pending;
Console currently depends on the qualified editor bundle from this repository.

Embedded authentication accepts the legacy `/api/studio` BFF and native
`/api/v1/studio` sessions backed by Console's captured transport. The native
adapter retains bounded human routes and delegates credential selection to
Console; see [the host-session contract](docs/embed-session.md#console-cookie-host-session).
Fixture validation does not establish deployed Console readiness.

The Console bundle also exposes the canonical SDK clients for dataset
tasks, uploads, submission status, and bounded file hashing. Its browser packaging
check is `npm run test:console-assets`; see [the public SDK setup](docs/embed-session.md).
The normal smoke suite builds the pinned Maputnik integration, runs these
production bundle checks in Chromium, and retains the checked assets with their
provenance. Console integration uses the bundle from the accepted revision.
These exports do not establish deployment readiness or a completed large-file
import → query → map journey.

The embedded editor includes a data and interaction inspector beside Undo/Redo.
It projects source/field consumers and incoming/outgoing connections from the
current Map, describes fields through the current caller's authorized
source catalog, and follows exact object IDs into the existing selection event.
Its support denominator includes runtime blockers and intrinsic source filters;
stored bindings alone do not establish working interactions. Authored map filters
remain separate from the existing temporary-filter reset. Metadata is transient,
serially requested with cancellation and an eight-second timeout; draft/session
switches close the inspector. Console conversation integration and installed
workflow qualification remain separate from the producer's fixture checks.

- **BYOM** — bring your own model: Studio talks to honua-server's Studio AI
  proxy, so the provider is the operator's choice (Bedrock, any hosted API, or
  a local model) and no key ever reaches the browser. Live turns use the SDK's
  `StudioAgentSession` to declare tools, execute them, and return results to
  the model; fixture-conversation mode remains available with no model at all.
- **Typed, not generated** — every mutation goes through a closed command
  vocabulary mirroring the SDK's agent-tools contract, applied by a reducer or
  by honua-server's `honua_studio_*` MCP tools. No arbitrary code eval; a live
  activity log shows every action, replayable step by step.
- **Durable artifacts** — Maps and Apps serialize to the Studio content
  kinds (`@honua/app-platform/studio`) and save through
  [honua-server](https://github.com/honua-io/honua-server)'s Studio content
  lifecycle: Drafts, immutable Versions, comparisons, release, rollback. Saving an active editor
  Version records the rendered center, zoom, bearing and pitch; reopening restores that view.
  Pending authored camera transitions finish at their target before capture.
  Without a rendered camera, the authored view is retained.
- **Collaboration through the platform** — asynchronous today via shared
  drafts and version history. Live co-editing exists server-side
  (honua-io/honua-server#2999, landed in honua-server PR #3035); Studio has no
  client for it yet.
- **A platform capability, not a client feature** — Maps and Apps live in
  honua-server, so any host can read them. Embedding Studio itself in
  [Honua Console](https://github.com/honua-io/honua-console) uses this repository's
  editor bundle. Installed Console authentication, approval and audience journeys
  still require live qualification against the release candidate.

The map style editor opens on the selected layer's common styling: color, opacity, and point
size, line width or polygon outline width, previewed live on the map, plus a Labels field
picker. Data-driven expressions stay read-only there and remain editable in the advanced
Maputnik pane, a pinned credential-free frame over the same authorized map draft. Color by
field offers one to five explicit categories or numeric breaks over an actual described field,
with a legend matching the painted classes. Preview never writes; Save map style writes the
draft, and saving a version and publishing stay separate actions. Active temporary filters
appear under the map controls in plain language, each with Clear, plus Reset all filters.
Reset never changes the saved map. Font/sprite resource transport and the full public artifact
journey remain unfinished.

The **Add widgets and controls** form authors data tables, category charts, legends,
layer lists and map controls through the same authorized draft commands as the agent.
Accepted edits enter Undo/Redo history; persistence failures retain the form values.
This is a bounded manual-authoring increment for
[honua-studio#213](https://github.com/honua-io/honua-studio/issues/213).
Configuration forms for every agent action and the installed Build journey remain unfinished.

## Status

**Self-hosted Preview, bring your own model.** Run a [published release](https://github.com/honua-io/honua-studio/releases)
(latest `v0.5.1`) or build from source.

The 2026.1 browser Preview gates are packaging integrity, security, runtime
configuration, and the in-repo browser and embed smokes. Hosted demo and
real-model journeys are separate from those packaging gates; rc.2 requires live proof. The 2026.2 graduation checklist is
[`docs/preview-release-posture.md`](docs/preview-release-posture.md).

Recorded default-branch fixture evidence, at `4d52431` (not candidate qualification):

- [CI run 43912181337](https://github.com/honua-io/honua-studio/actions/runs/43912181337)
  passed typecheck, style, build, 1,906 Vitest tests across 157 files, and 53 Node
  live-harness contracts.
- [Smoke run 43912181304](https://github.com/honua-io/honua-studio/actions/runs/43912181304)
  passed the container, browser, production Console-assets and Blazor jobs. The browser
  job reported 65 passed. Console assets reported seven passed and Blazor reported six passed.
  These fixture and packaging checks do not prove a real model turn or live publication.

Recorded scheduled demo canary evidence (separate from installed candidate qualification):

- [Demo canary 45316546243](https://github.com/honua-io/honua-studio/actions/runs/45316546243),
  the latest completed scheduled run at `2547c62` on 2026-11-24, reported **one passed, three
  failed, zero skipped**, with retries disabled. Following
  [#338](https://github.com/honua-io/honua-studio/pull/338), scheduled runs take a separate
  workflow branch that excludes the two real-model journeys (manual `workflow_dispatch` with
  `all` still runs them). Boot passed. Map/App lifecycle failed on
  `POST /v1/studio/package-drafts` with HTTP 503 (`capability-unavailable`,
  `missingDependency: "redis"`) because the demo server ran without a Redis connection for the
  proposal/approval store. Style and filters failed during dataset verification (`recipe-status`:
  `Cannot use this dataset: 'layerId' is required and must be a non-negative integer.`). Scripted
  MCP compose timed out after `add_layer` waiting for the added layer to appear in the
  Map layer list. Readiness (`live-readiness.json`) still reported
  `consoleApprovalConfigured: false` and `approvedProviderAvailable: false` (Bedrock adapter only;
  no allowed Opus 5.5 or Sol provider).
- Dated history: [#212](https://github.com/honua-io/honua-studio/issues/212) reported nightly
  canary failures beginning 2026-10-22; [#216](https://github.com/honua-io/honua-studio/pull/216)
  fixed the stale immediate-`Published` expectation and skipped MCP journeys, and
  [Demo canary 43987714041](https://github.com/honua-io/honua-studio/actions/runs/43987714041)
  at `4d52431` on 2026-11-17 reported **three passed, three failed** (boot, style and filters, and
  scripted MCP passed; publication stopped on absent `HONUA_LIVE_CONSOLE_URL` and both real-model
  journeys refused invocation before a provider call). The earlier demo HTTP 400 remains
  [honua-server#7092](https://github.com/honua-io/honua-server/issues/7092).

The candidate qualification workflow prepares the **customer quickstart Compose stack on the
CI runner**, using the server, Console and executor digests in `scripts/live-compose-images.json`.
It packages the quickstart from the matching server source, retains its management/executor
services, records running image identities, creates a dedicated OIDC test person and attempts
approval of the pending publication through Console. Direct Anthropic Opus 5.5 uses the
`HONUA_LIVE_ANTHROPIC_API_KEY` Actions secret; provider disclosure approval and bounded invocation
admission remain enforced. Setup does not invoke a model. The demo remains a separate, non-gating
scheduled canary.

For model-free OIDC lifecycle proof, select `oidc-lifecycle` in the manual Compose workflow,
or set `HONUA_LIVE_QUALIFICATION_MODE=oidc-lifecycle` for each of the `check`, `prepare`,
`start` and `qualify-live-compose.mjs` commands. This mode creates the same dedicated OIDC
person and Console fixture, omits the provider secret, disables the AI proxy and allows zero
model calls. It runs only the live Map lifecycle journey: save, compare, request publication,
approve through a fresh OIDC browser session, and render the exact approved public version
anonymously. Evidence records the mode and zero-call budget. It proves only this lifecycle;
it does not establish real-model or whole-workflow qualification. Both modes use the existing
image lock; proof for a newer release candidate requires matching pinned images and a recorded
live pass. The [recorded model-free OIDC lifecycle run](https://github.com/honua-io/honua-studio/actions/runs/45770778032)
at `743f52d` passed **one passed, zero failed, zero skipped, zero retries and zero flaky tests**
in 11.9 seconds with zero model calls and zero rejected calls, using candidate server/executor
`704e2f4a` ([candidate build 45558681402](https://github.com/honua-io/honua-server/actions/runs/45558681402))
and Console `d049bece` ([build 45482663839](https://github.com/honua-io/honua-console/actions/runs/45482663839),
verified against the edge-served `index.html`).

The [recorded Compose qualification](https://github.com/honua-io/honua-studio/actions/runs/42708610393)
ran on branch head `1521734`, which is not current main. It used server/executor `9d2169cc`
from [candidate build 42665713376](https://github.com/honua-io/honua-server/actions/runs/42665713376)
and Console `97631d3`. It recorded **four passed, one failed, zero skipped, zero retries and
zero flaky tests** in 29.3 seconds. That receipt does not qualify `5ba4acc`.

| Journey | Observed result |
| --- | --- |
| Stack identity/readiness and Studio boot | Passed |
| One real Opus 5.5 chat turn | Passed; 33 input / 5 output tokens |
| Pending publication, then Console test-person approval | Passed; proposal succeeded and the saved version became published |
| Anonymous published view | Passed; the exact approved version rendered in a fresh browser context |
| Model-selected authoritative composition | Failed; a fourth chat request was rejected with HTTP 429 by the three-call guard before forwarding |
| Scripted MCP composition against the real server | Passed |

The artifact retains runtime identity, readiness, browser error context, redacted server/Console
logs and `live-model-usage.json`. Diagnostics, artifact upload and teardown passed. All three
forwarded model calls returned HTTP 200 and retained completed usage: 33/5, 32,890/119 and
33,063/263 input/output tokens, totaling 65,986 input and 387 output tokens. One further request
was rejected before forwarding. This run recorded no thinking-block rejection. The earlier
thinking-block failure remains [honua-server#7122](https://github.com/honua-io/honua-server/issues/7122).
The call-budget failure alone does not establish a product defect. Do not raise the budget,
weaken an assertion, or dispatch another paid run without main authorization.

Studio remains **not live-qualified for rc.2**.

On an installed verification cohort, `npm run test:browser:cohort` with `HONUA_COHORT_AUTHOR=1` builds current Studio against the installed server. The non-coder recipe created a map and table from a published layer whose catalog identity is `serviceLayerIndex` rather than `layerId`, saved one version, and received HTTP 202 with publication status 4. The anonymous published route stayed absent. Password Console sign-in opened the approval panel, and the server refused the review because human approval requires an interactive OIDC session. That result predates the password-human approval support in server PR #7955. The cohort harness now requires a fresh password session to approve the selected proposal through Console, an accepted receipt for the saved version, and an empty anonymous browser that loads and renders that exact public version. These updated assertions have not yet passed on an installed cohort. The scheduled demo canary remains separate and red as recorded above (boot passes; lifecycle, style/filters and scripted MCP fail on the demo, while real-model journeys are quarantined on the schedule), and does not establish or substitute for installed qualification.

The Compose qualification limits each model request and the provider default to 1,024 output
tokens. A shared loopback guard permits at most three chat requests across all browser workers;
the pinned server disables provider HTTP retries. A completed harness must retain provider-reported
prompt and completion tokens in `live-model-usage.json`; the latest run retained completed usage
for all three forwarded calls. Publication also renders the approved public version anonymously
in a fresh browser context; those publication assertions passed in the `1521734` run.
The three-call allowance covers one short chat response and a two-call composition turn (one
tool action, then its closing response); extra rounds fail the qualification without another
provider invocation. Model-selected composition requested a fourth call and failed.

The keyboard lifecycle fixture (`test/playwright/keyboard-map-journey.spec.mjs`) creates
a recipe map, labels the selected field, saves that style, saves a version and
explicitly confirms publication against the mock REST store. It allows at most 100
keyboard actions, counting each traversal key, activation key or text entry, and
checks axe at the recipe, rendered map, style editor and confirmation in both themes
and color modes. Studio's own controls perform the style and label steps. A signed-in
Console session against a live server remains a separate proof.


2026.1 ships Studio as a **self-hosted Preview, not GA**. There is still no
hosted instance you can click into. CI builds the image and runs a browser
BYOM preview against it: the page loads from the container, runtime
`/config.json` points at the candidate, a local model selects from the full
tool catalog, and the browser composes, saves, reopens, and proposes. A
separate approver returns the URL. That journey does not use a demo
credential or a hosted model, and it is not a substitute for the Preview
publish gates. Each `v*` release, cut by Release Please, runs
[`release.yml`](.github/workflows/release.yml), which builds reproducible
standalone and Console tarballs, pushes the version-only image
`ghcr.io/honua-io/honua-studio:<version>`, attaches both tarballs, their
checksums and a receipt binding version/source SHA/image digest to the GitHub
release, and records a build-provenance attestation for each tarball with the
repository
([how a release is cut](docs/preview-release-posture.md#cutting-a-release)). Published
versions are on the
[Releases page](https://github.com/honua-io/honua-studio/releases); from v0.1.1
on, each includes standalone and Console tarballs, checksums, and a source/image
receipt (v0.1.0 carries no assets);
see [`docs/self-hosted.md`](docs/self-hosted.md). Standing Studio up
on the public demo remains a 2026.2 decision (D2), so treat every capability
below as something you verify by running it, not by visiting a URL.

The founding specification is
[#1 — agent-composed dynamic UI](https://github.com/honua-io/honua-studio/issues/1),
scoped for delivery by [#2 — Studio v0.1](https://github.com/honua-io/honua-studio/issues/2);
the first flagship deployment is the statewide Hawaii demo
(honua-io/honua-sdk-js#776).

### What works today

| Capability | Where | Landed |
| --- | --- | --- |
| App shell, design system, one embeddable element (`<honua-studio-app>`) | `src/elements/`, `src/theme/` | #11, #13 |
| OIDC Authorization Code + PKCE sign-in, tokens in memory only | `src/auth/` | #12 |
| Chat console, activity log, deterministic fixture-conversation mode | `src/chat/`, `src/composition/fixture-conversation.ts` | #14 |
| SDK-owned live agent loop over honua-server's Studio AI proxy — declares tools, executes model-selected calls, and feeds results back | `@honua/sdk-js/studio-agent`, `src/elements/studio-chat-element.ts` | #40 |
| Composition engine — intent reducer, preview, undo/redo, pinning | `src/composition/` | #15 |
| MCP tool plane — JSON-RPC client against honua-server's `/mcp`, tool bridge, orchestrator. honua-server publishes 23 `honua_studio_*` tools; this client has typed wrappers for the 18 draft-lifecycle/composition ones (`STUDIO_MCP_TOOL_NAMES`) | `src/mcp/` | #16, #31 |
| MapLibre canvas that mutates as tool calls stream | `src/map/composition-map-view.ts` | #27 |
| Map controls — 13 of the closed 14-kind vocabulary render; `search` reports as explicitly unsupported (no provider field upstream) | `src/controls/` | #29 |
| Chrome widgets — layer list (TOC), legend, compare, time, data grid, bar/line/pie charts; source-scoped filter controls filter bounded chart/table rows before aggregation and pagination | `src/widgets/`, `src/elements/studio-widget-deck-element.ts` | #34 |
| Studio content lifecycle UI — Draft, Version, compare, release, rollback against honua-server's Studio lifecycle REST API | `src/lifecycle/` | #17 |
| Explore a dataset starter — authorized vector source and actual fields create a canonical map/table/category-filter draft in the existing grid; preview is illustrative | `src/recipes/`, `src/app/recipe-controller.ts` | #135 |
| Processes registry-driven node palette, port connections and configuration with advanced graph JSON, plus separate local-code adapters; visual and live end-to-end qualification pending | `src/gp/process-editor.ts`, `src/gp/custom-process-editor.ts` | #104 |
| Conversational GP authoring, with execution behind a human-confirmed gate | `src/gp/` | #18 |
| Embedding proofs — bare static harness and a real Blazor Web App host | `harness/bare/`, `harness/blazor-host/` | #13, #19 |
| Model-quality eval corpus for the composition loop — typed fixture scoring plus supplemental live semantic diagnostics with per-turn server readback ([`docs/evals.md`](docs/evals.md)) | `src/evals/` | #46 |
| Candidate journeys record one row per source SHA and stay switched off until `HONUA_CANDIDATE_JOURNEYS` is `on` and the pinned server revision is that SHA. No schedule. | `.github/workflows/live-candidate-journeys.yml` | #228 |
| The demo-only model-free live style/filter journey uses the seeded zoning layer and checks painted styles, temporary filters, and saved draft state. Restoration awaits a new live receipt; fixture evidence alone does not qualify the demo. | `test/playwright/live-demo-journeys.spec.mjs` | #238 |
| `@live` journeys build Studio from the checkout against a digest-pinned customer Compose stack. [Latest Compose qualification](https://github.com/honua-io/honua-studio/actions/runs/42708610393) at `1521734` (not current main): 4 passed, 1 failed, 0 skipped; publication and anonymous rendering passed; model-selected composition stopped at the three-call guard. [Latest scheduled demo canary](https://github.com/honua-io/honua-studio/actions/runs/45316546243) at `2547c62` (2026-11-24, model journeys quarantined on schedule): 1 passed, 3 failed, 0 skipped — boot passed; lifecycle hit draft-store HTTP 503 (`missingDependency: redis`), style/filters failed `layerId` validation, and scripted MCP timed out awaiting the added layer; readiness still reports no Console approval configuration and no approved model provider (see [Status](#status)) | `.github/workflows/live-demo-smoke.yml`; separate demo canary in `live-demo-canary.yml` | #19, #20 |

Layer rendering supports public **PMTiles vector and raster archives**, plus
vector sources reached over OGC API Features or a GeoServices FeatureServer.
Other catalog sources resolve to a visible "unrenderable" note with a reason.

For PMTiles, the catalog descriptor uses `protocol: "pmtiles"` and
`locator: { url: "https://…/archive.pmtiles", sourceType: "vector" }` (or
`"raster"`). Vector layers must name `metadata.honua.sourceLayer`, matching a
layer inside the archive, and use a compatible `fill`, `line` or `circle` type.
Raster layers use `type: "raster"`. Draft projection saves the native source
binding and map style through the existing approval-controlled lifecycle;
published audiences read the same archive anonymously. The archive server must
support CORS and HTTP 206 byte ranges (expose `Content-Range` and a strong `ETag`
on every response), without
cookies, bearer credentials or redirects. Each requested range is limited to
16 MiB, including each decoded gzip directory, metadata block and tile. Uncompressed
and gzip archives are supported; each map holds at most 64 archives. These are reader capabilities;
archive creation and live deployment qualification remain separate work.

COG rendering awaits a supported public SDK decoder ([#254](https://github.com/honua-io/honua-studio/issues/254)).
The native-file direction follows [ADR-0087](https://github.com/honua-io/honua-server/blob/trunk/docs/internal/contributor/adr/0087-native-client-protocols.md).

The demo canary's manual `journeys` input defaults to `all`; scheduled runs take a
separate workflow branch that excludes the two real-model journeys (regardless of
readiness) until the workflow is updated.
Select `model-free` to run only boot, direct style/filter and scripted MCP journeys
using the existing demo credential, without model calls or publication. This focused
receipt does not qualify the full live suite. The scripted MCP journey discovers a
published vector source and its fields from the target server before replaying
layer and chart intents; it verifies deployed MCP mutations and stored Draft state,
without establishing a real assistant pass.

### In progress

- **Live model quality is not a release gate yet.** The full chat → tool call
  → canvas loop now runs through `StudioAgentSession`, while the eval corpus
  ([#46](https://github.com/honua-io/honua-studio/issues/46),
  [`docs/evals.md`](docs/evals.md)) scores fixture transcripts in PR CI today
  and can run scripted or signature-verified model turns against an owned real
  server with `npm run evals:server`. Live runs also report semantic role/configuration checks independently of fixture identifiers, while retaining the strict score; missing authoritative styles remain unmet prerequisites. The [authoritative style provider](docs/authoritative-styles.md) resolves real server definitions for supported vector layers and accepts actual browser observations for hash-bound semantic verification. Signed text-only diagnostic replies are verified separately from SDK-verified action rounds. The scheduled model-quality gate remains
  follow-up work.
- **Processes live qualification remains pending.** Console's built-in and custom
  Processes views use the server-backed adapters in `src/gp/process-editor.ts`
  and `src/gp/custom-process-editor.ts`. Their installed edit/run/debug/output
  journey still needs qualification. The older standalone GP compatibility panel
  (`src/gp/job-client.ts`, [#35](https://github.com/honua-io/honua-studio/issues/35))
  continues to use the fixture job store.
- **Fixture chat and MCP clients remain local.** The
  `@honua/sdk-js` / `@honua/app-platform` / `@honua/sdk` pin is `0.5.2`
  ([#30](https://github.com/honua-io/honua-studio/issues/30),
  [#260](https://github.com/honua-io/honua-studio/issues/260)), which carries
  the SDK's declarative interaction compiler and Studio lifecycle client —
  both now in use, the second behind `src/lifecycle/composition-draft-store.ts`.
  Live model turns now use `@honua/sdk-js/studio-agent`; the local chat
  transport remains the deterministic fixture seam and the local MCP client
  still powers the existing lifecycle/tool orchestrator. The console's
  lifecycle client (`src/lifecycle/`) stays for reasons recorded in its module
  header. The SDK now includes enumeration and extended lifecycle types;
  consolidating the remaining adapter and its POST refresh behavior is follow-up work.
Both the Console chat and standalone Studio chat include the SDK's
versioned GIS workflow knowledge alongside freshly resolved host context. This
guidance grants no authority: current tool discovery, resource permissions,
approval policy and canonical receipts still control every action. Installed
native model and visual workflow qualification remains pending.

- **Live map edits delegate to the server.** Control and
  interaction commands ([#43](https://github.com/honua-io/honua-studio/issues/43))
  use the landed `honua_studio_*` tools, following visibility delegation in
  [#31](https://github.com/honua-io/honua-studio/issues/31). Routing remains a
  static `serverToolName` table until sdk-js#1397 supplies discovery.
- **Embedded editor Versions use the server lifecycle.** Hosts can save
  the active map as an immutable version, list its versions, and reopen one
  as a new draft through the [element methods](docs/element-contract.md).
  Pending visual edits settle first; a session or map change rejects stale
  results. This does not publish the map or qualify the complete installed
  Console journey.
- **Read-only App views are available to hosts.**
  `createReadOnlyAppView` mounts the map and widget deck over one private
  controller, with bounded current-reader source transport and local controls.
  `createReadOnlyMapCanvas` remains available for map-only hosts. Both avoid an
  editor or lifecycle write path. Audience-route integration and actual published
  map/app rendering remain unqualified until the integrated host journey passes.
  See the [canvas contract](docs/element-contract.md#read-only-map-canvas).
- **Embedded publication has an explicit host review boundary.** Hosts can
  review a saved version, then submit its publication with a retained command
  identity. Changed session, map or immutable content is refused; retries keep
  the original settings and command. Console controls, durable host recovery
  and live audience qualification are still being integrated.
- **The person publishing chooses route and visibility.** When a saved version
  has no publication intent, the lifecycle panel's confirm dialog asks for a route
  (suggested from the content key) and a visibility with no default, and the
  publish request carries exactly that choice. It never borrows publication
  settings from the current draft or infers public visibility.
- **Approval receipts are distinct from completion.** Lifecycle publication
  and rollback show HTTP 202 approval requests as awaiting separate human
  approval, retaining operation and proposal references in activity events.
  Unknown pending responses never count as completed mutations. MCP draft edits
  also retain approval handles, leave the canvas unchanged, and block duplicate
  proposals. Hosts can read an authorized completed draft with
  `resumeLiveDraft(draftId)` after separate human approval;
  no held mutation is replayed. Focused fixture coverage passes 45 tests across
  five files; installed approval/completion remains to be verified.
- **Sharing follows server policy and stays Preview**
  ([#26](https://github.com/honua-io/honua-studio/issues/26)). The self-hosted
  fixture smoke submits a canonical immutable-version proposal, keeps the
  handle across a reload boundary, shows pending, rejected, and failed in
  the conversation, and copies a server-issued link only after a different
  principal approves. In that configured fixture, private and public both wait.
  The client also recognizes the server's direct `Published` receipt and displays
  its verified share URL. This is receipt handling, not a qualified live
  agent publication journey. This is not a GA claim
  ([posture](docs/share-preview-posture.md)).

### Not started

- A hosted Studio instance on the demo server. Published Preview releases exist;
  the hosted demo remains decision D2. Passing fixture/container checks do not
  establish hosted model or publication qualification.
- Raster and image layers: COG, ImageServer, WMS
  ([#36](https://github.com/honua-io/honua-studio/issues/36)).
- 3D — scene projection, 2D/3D toggle, scene agent tools
  ([#37](https://github.com/honua-io/honua-studio/issues/37),
  [#38](https://github.com/honua-io/honua-studio/issues/38),
  [#39](https://github.com/honua-io/honua-studio/issues/39)).
- Dual-mode visual style editor
  ([#22](https://github.com/honua-io/honua-studio/issues/22)).

## Run it

```bash
nvm use           # Node 22.23.3 (.nvmrc)
npm ci
npm run dev       # http://localhost:5173 — mock honua-server fixture, no network, no model
```

`npm run dev` is the zero-setup path: `mock-server.mjs` plays honua-server
*and* a fake OIDC issuer with an auto-approving user, so "Sign in" completes
instantly and the fixture conversation drives the canvas without a model.

Against a real server:

```bash
HONUA_BASE_URL=http://localhost:8080 npm run dev:live
```

The catalog reads the authenticated, paged `honua_list_layers` MCP tool and
keeps each service/layer identity in an explicit map locator. **Add to map** uses
the normal composition command path with that identity. The home Studio content
list reads `/api/v1/studio/content-items`: labels are content keys (`packageKey`) and badges
are actual `draft`, `current`, or `published` item states. Empty content stores
show an empty list. Unknown geometry and ambiguous older bare-service references
remain visibly unrenderable rather than becoming a guessed polygon or layer zero.

Live mode reaches a real honua-server for the catalog, `/mcp` tool plane,
Studio content lifecycle, and Studio AI proxy. A model-selected SDK tool mutates the
same composition controller the canvas renders, then its structured result is
fed back to the next assistant round.

## Development

Phase 0 scaffold (honua-io/honua-studio#3): a Vite + TypeScript app shell
consuming [`@honua/sdk-js`](https://github.com/honua-io/honua-sdk-js),
Biome for lint/format, Vitest for unit tests, and Playwright for browser
boot smokes.

The app itself is exactly one embeddable custom element,
`<honua-studio-app>`, mounted by a thin bootstrap (`src/main.ts`) — see
[`docs/element-contract.md`](docs/element-contract.md) for the full
element/attribute/event contract (honua-io/honua-studio#5) and
[`docs/embed-session.md`](docs/embed-session.md) for how a host injects a
session. Two harnesses prove third-party embedding actually works, not just
the standalone shell: the bare static harness (`harness/bare/`) and a real
Blazor Web App test host (`harness/blazor-host/`, README there) that
exercises the hazards a bare page can't — enhanced navigation, render-mode
re-instantiation, router URL ownership, focus across shadow DOM.

See [Run it](#run-it) above for the dev-server commands.

### Architecture

`src/main.ts` mounts `<honua-studio-app>`; every surface is a custom element (`src/elements/`). The composition
path: chat SSE or fixture transport (`src/chat/`) → `ToolCallOrchestrator` (`src/mcp/orchestrator.ts`) →
`src/mcp/tool-bridge.ts`, which decides local reducer (`src/composition/reducer.ts`) vs. server tool over
honua-server's `/mcp` (`src/mcp/client.ts`) → the MapLibre canvas (`src/map/composition-map-view.ts`) and the widget
deck (`src/widgets/`). Command vocabulary lives in `src/composition/commands.ts` (history/undo/pinning in
`controller.ts` + `history.ts`); `STUDIO_MCP_TOOL_NAMES` (`src/mcp/studio-tools.ts`) holds the typed wrappers for the
`honua_studio_*` tools honua-server publishes. Persistence is honua-server's Studio content lifecycle via `src/lifecycle/`,
whose `composition-draft-store.ts` is the single wire-conversion seam; publish/rollback sit behind a human gate, so
nothing under `src/composition/**` may reach a client carrying those methods. Auth (`src/auth/`) is OIDC
Authorization Code + PKCE, public client, tokens in memory only; embedded hosts hand off a session instead.

Contracts live in `docs/`: [`element-contract.md`](docs/element-contract.md),
[`embed-session.md`](docs/embed-session.md), [`ai-chat-wire-contract.md`](docs/ai-chat-wire-contract.md)
and [`evals.md`](docs/evals.md). The v0.1 specification is `.specifica/studio-v0/spec.md`.

### Authentication (honua-studio#4)

Map feature requests use the current Studio session through an asynchronous MapLibre
protocol scoped to each map. Only configured Honua GeoServices query and OGC items
routes receive bearer credentials; external sources, metadata and other resources do
not. The transport rejects redirects, refreshes once after an authorization failure,
and cancels pending requests when the map is removed. Tokens are never stored in
styles, Maps, Apps or source URLs.


Studio signs in to honua-server with OIDC Authorization Code + PKCE for a
public client — never a client secret, and tokens live in memory only (no
localStorage/sessionStorage persistence of credentials; see `src/auth/` and
[`docs/embed-session.md`](docs/embed-session.md)). `npm run dev` needs
nothing extra: `mock-server.mjs` also plays a fake OIDC issuer with an
auto-approving fixture user, so clicking "Sign in" completes instantly with
no login form.

Against a real deployment, point Studio at your operator's actual external
IdP (the same `Authority` honua-server validates bearer tokens against).
Development accepts environment variables:

```bash
HONUA_BASE_URL=http://localhost:8080 \
HONUA_OIDC_ISSUER=https://idp.example.com/realms/honua \
HONUA_OIDC_CLIENT_ID=honua-studio \
npm run dev:live
```

Production bundles instead load the versioned `/config.json` contract, so
server, OIDC, and model-transport settings can change without rebuilding.
See [`docs/self-hosted.md`](docs/self-hosted.md) for the container, static
bundle, clean-machine launch, and credential boundary.

Embedded inside another shell (honua-console's `/studio`, or any
third-party host), Studio never runs its own OIDC flow — the host hands off
an existing session instead. See
[`docs/embed-session.md`](docs/embed-session.md) for the full contract.

Other commands:

| Command | Purpose |
| --- | --- |
| `npm run build` / `npm run preview` | Production build / preview it locally |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run check` / `npm run check:fix` | Biome lint + format check / autofix |
| `npm test` | Unit tests (Vitest), including the composition-loop eval corpus (see [`docs/evals.md`](docs/evals.md)); current audience integration totals and installed end-to-end workflow qualification remain pending |
| `npm run test:browser:install` | One-time: download the Playwright chromium build the `test:browser*` commands need |
| `npm run test:browser` | Builds, then runs Playwright boot/harness/journey/accessibility tests (chromium); includes camera save/reopen from world and bbox views, plus the Explore recipe rendered/filter/save-reopen and lost-response/denied-source journeys; the editor toolbar fixture checks phone layouts at default and 200% root text plus the desktop row. Installed embedded Console reflow proof remains pending |
| `npm run test:console-assets` | Builds production Console assets, then runs six public-export and current-reader rendering checks, including root, Console and nested worker asset mounts. Vendor the pinned Maputnik source first with `node scripts/vendor-maputnik.mjs <pinned-maputnik-checkout>`; the CI smoke suite does this and retains the checked bundle |
| `npm run test:self-hosted-preview` | Browser BYOM preview receipt against the built `honua-studio:ci` image; needs that image and Playwright chromium. The container smoke builds the image, then runs this. Uses no demo credential |
| `npm run test:browser:blazor` | Builds the Blazor Web App test host (`npm run build:blazor-host`), then runs `harness/blazor-host`'s spec — needs the .NET SDK, see `harness/blazor-host/README.md` |
| `npm run test:browser:live` | Builds and runs the `@live` journeys when `HONUA_LIVE_BASE_URL` and `HONUA_LIVE_API_KEY` are set. The style/filter journey uses the seeded demo catalog by default. For a disposable candidate, `HONUA_COHORT_AUTHOR=1` explicitly imports four synthetic polygons and enables the same styling, filtering, persistence and accessibility assertions. `HONUA_LIVE_EXPECT_AI_DISABLED=1` makes boot assert an unconfigured assistant; it does not qualify either assistant journey or relax model selection. The qualification workflow starts the locked customer Compose stack, creates a dedicated OIDC test person and supplies private per-run credentials. Publication asserts pending and an unchanged pointer, clicks Approve through Console in a fresh browser context, then independently verifies the accepted request and exact published version. Direct Anthropic Opus 5.5 uses `HONUA_LIVE_ANTHROPIC_API_KEY`; automatic retries are disabled. The separate demo canary uses the external Console URL/profile/IdP variables and approver username/password secrets described in AGENTS.md. |

Design tokens live in `src/theme/`: `tokens.css` holds the structural
spacing/type/radius/elevation scale, and `theme-standalone.css` /
`theme-console.css` are swappable color + density token SETS — the console
embed restyles Studio's chrome by flipping a `data-theme-set` attribute,
with zero component code changes (REQ-002). `src/theme/theme-loader.ts`
owns that attribute plus light/dark (`data-theme`, following
`prefers-color-scheme` unless overridden). The home view
(`src/pages/home.ts`) doubles as the live token-switch demo.

## License

Apache-2.0

Source filter controls share their exploration clauses with charts and tables over
the exact same source. Layer-specific interaction filters remain local to their
layer. Unsupported widget filter expressions render a blocker. Filtering uses the
loaded bounded rows; it does not claim complete aggregates for a truncated source.
Filter gestures are exploration state, while the saved Map retains the
controls and bindings needed to use them again after reopening.

Explore a dataset is the single 2026.1 starter from
[Studio #135](https://github.com/honua-io/honua-studio/issues/135). Its versioned
descriptor declares the existing 2D map, table, categorical filter and widget grid.
The preview contains no live data. Discovery verifies the current caller's published
Honua FeatureServer identity, geometry and field schema, then reads at most 100
records to check a string category with usable values. The table accepts 1–8 actual
columns; a source with no compatible category or readable features is refused.
Creation rechecks inputs and map-draft capability, uses the canonical map lifecycle,
and retains its exact request and Idempotency-Key for uncertain-response retries.
Closing an in-flight submission fences attachment; explicit retry recovers the
same accepted draft. Ordinary inspector and conversation edits, versions and the
separate publication approval path apply afterward. The fixture journeys exercise
browser behavior against the mock REST/MCP server; installed, authenticated source
permissions and production publication policy still require external qualification.
Compare places and Track change over time remain the broader
[server #2439](https://github.com/honua-io/honua-server/issues/2439) work for 2026.2.

Date-range controls emit ISO date-only strings (`YYYY-MM-DD`). Their inclusive
bounds are compared lexically against source fields in the same representation;
numeric epoch fields are not coerced into dates. Numeric ranges remain numeric,
and mixed-type or nonfinite bounds are rejected. Broader source-specific temporal
normalization requires an explicit adapter and is not claimed here.

Released App views mount the saved source-filter controls against a
private audience exploration context. Select/date gestures filter the audience
map, chart and table together; clearing restores the loaded rows. The viewer
exposes no editor, save, publication or approval capability and reads source data
only through the current audience's bounded GET transport. Controls requiring
a map-affordance bridge remain explicitly unavailable in this read-only host.
