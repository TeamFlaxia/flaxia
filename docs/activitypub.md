# ActivityPub Federation

Flaxia federates with other ActivityPub services (Mastodon, GoToSocial, Misskey, …).
This document is the specification of the implementation: what the instance
publishes, what it accepts and how it is tested.

## Architecture

```
┌──────────────┐     ┌──────────────────┐     ┌──────────────┐
│  Remote      │────▶│  /api/inbox      │────▶│  Queue       │
│  Instance    │     │  (SvelteKit API) │     │  Consumer    │
└──────────────┘     └──────────────────┘     └──────────────┘
                                                        │
                                                        ▼
                                              functions/lib/activitypub/handlers.ts
                                              (store the activity)
┌──────────────┐     ┌──────────────────┐     ┌──────────────┐
│  Remote      │◀────│  Queue Delivery  │◀────│  functions/  │
│  Instance    │     │  (Queue Worker)  │     │  api/routes/ │
└──────────────┘     └──────────────────┘     └──────────────┘
```

### Modules (`functions/lib/activitypub/`)

| Module | Responsibility |
|---|---|
| `context.ts` | JSON-LD contexts, media types, content negotiation |
| `text.ts` | Remote HTML → plain text, plain text → HTML, hashtags, mentions |
| `actor.ts` | Actor URLs, actor document, WebFinger resources, local actor lookup |
| `note.ts` | Note objects, audience mapping (`to`/`cc`) |
| `activities.ts` | Builders for every activity the instance sends |
| `signature.ts` | HTTP Signatures: parsing, signing, verification (no network) |
| `fetch.ts` | Network access: SSRF guard, actor documents, key resolution |
| `webfinger.ts` | WebFinger discovery document |
| `inbox.ts` | The verification pipeline of both inbox endpoints |
| `handlers.ts` | Processing of the received activities |
| `delivery.ts` | Delivery: one message per remote inbox |
| `attachments.ts` | Incoming attachment URLs → `post_attachments` |
| `authors.ts` | Decorate stored remote posts with their actor profile |
| `keys.ts` | Per-account signing key creation and lookup |
| `crypto.ts` | PEM import/export, RSA key generation |

The route handlers (`functions/api/routes/activitypub.ts`) only map paths to
modules; the queue worker (`functions/queue-worker.ts`) only decides what to do
with a message.

## Endpoints

All paths below are served under `/api`. The root discovery documents
(`/.well-known/webfinger`, `/.well-known/nodeinfo`, `/host-meta`) are served by
SvelteKit `+server.ts` routes that bridge the modules in `functions/`. Most
parameterised legacy paths (`/actors/…`, `/notes/…`) redirect to `/api/…`, see
`src/hooks.server.ts`; legacy inbox paths (`/users/…/inbox`, `/actors/…/inbox`)
are handled directly instead of redirected, so the signed request target is not
changed by a redirect.

| Endpoint | Purpose |
|---|---|
| `GET /api/.well-known/webfinger?resource=…` | Discovery of an account (`acct:` and profile URL) |
| `GET /api/host-meta` | LRDD host meta, points at the WebFinger endpoint |
| `GET /api/.well-known/nodeinfo` | NodeInfo discovery document |
| `GET /api/nodeinfo/2.1` | NodeInfo document of the instance |
| `GET /api/actors/:username` | Actor document (Person) |
| `GET /api/actors/:username/followers` | Ordered collection of the followers |
| `GET /api/actors/:username/following` | Ordered collection of the followed accounts |
| `GET /api/actors/:username/liked` | Ordered collection of the liked notes |
| `GET /api/actors/:username/featured` | Ordered collection (empty) |
| `GET /api/actors/:username/outbox` | Ordered collection of the published activities |
| `GET /api/notes/:noteId` | The Note of a post |
| `POST /api/actors/:username/inbox` | Personal inbox of an actor |
| `POST /api/inbox` | Shared inbox of the instance |

The actor document publishes the collections, the shared inbox, the key and
the flags a peer needs (`manuallyApprovesFollowers`, `discoverable`,
`indexable`).

## Supported activities

| Activity | Direction | Notes |
|---|---|---|
| `Create` (Note) | Both | A Note from a followed account is stored as a hidden mirror with its remote author; it is not shown in any local feed |
| `Follow` | Both | The `Accept` is queued, not delivered inline |
| `Accept` | Inbound | Marks a remote follow as accepted |
| `Reject` | Inbound | Marks a remote follow as rejected |
| `Like` | Both | Flaxia's "fresh" is the like; stamps are carried in `content`/`_misskey_reaction` |
| `Announce` | Both | Flaxia's "reload" is the boost |
| `Undo` | Both | Follow, Like, Announce and Block; the retracted target may also be named on the Undo's `to`/`cc` audience (as Flaxia's own Undo does) |
| `Delete` | Outbound | Deletes a note or a remote actor; the object may be a bare string URL or an object with `id` (`Person`/`Tombstone`). Inbound `Delete` is acknowledged but no longer applied |
| `Block` | Inbound | Records a blocked remote actor |
| `Move` | Inbound | Remembers that a remote actor moved; the new actor URL comes from `target` (Mastodon) or `movedTo`, as a string on the signing actor's origin |

An activity is only ever applied for the actor that signed it. An `Undo` that
refers to another actor is ignored. Inbound `Delete` and `Update` are
acknowledged by the inbox but no longer processed — there is no displayed
remote content to hide or refresh.

## Reactions

A Like may carry a stamp: Misskey puts the reaction in `content` and
`_misskey_reaction` (plus an `Emoji` tag for custom emoji), while Mastodon and
other peers send a plain Like. Inbound Likes are recorded once per remote actor
and move the post's `fresh_count`; their stamps are no longer stored or shown
as reaction chips (that display was part of the removed inbound views).

Outbound Likes and their Undo carry the same two fields. Fresh uses `❤️`, and
generic emoji reactions on public/unlisted posts are sent as Likes with their
own stamp. Mastodon ignores the extra fields. Flaxia does not send
an `Emoji` tag with an icon URL for custom stamps, so a Misskey instance that
does not already know the shortcode may render it as text rather than an
image.

## Audience

| Visibility | `to` | `cc` |
|---|---|---|
| `public` | `…#Public` | followers, mentions |
| `unlisted` | followers, mentions | `…#Public` |
| `private` | followers, mentions | – |
| `direct` | mentions | – |

Mentions are published as `tag` entries (`Mention`), hashtags as `tag` entries
(`Hashtag`).

For inbound activities the mapping is reversed: `visibilityFromInboundAudience()`
in `handlers.ts` reads `to`/`cc` from both the activity and the Note, accepts the
Public collection along with its aliases, and recognises a followers collection
only when it belongs to the signing actor. An absent audience keeps the
historical `public` default; a recipient named only in `bto`/`bcc`/`audience`
becomes `direct`.

## Authentication & Security

### HTTP Signatures

* Draft Cavage (`draft-cavage-http-signatures-12`) and RFC 9421
  (`Signature-Input` + `Signature`, including `Content-Digest` / RFC 9530),
  both RSA-SHA256. RFC 9421 is tried first when advertised; the draft path
  remains available for older peers (including Mastodon double-knocking).
* A draft signature has to cover `(request-target)`, `date` and – for a
  request with a body – `digest`. An RFC 9421 signature has to cover a target
  component (`@target-uri`, `@request-target` or `@path`) and, for a request
  with a body, `content-digest` or `digest`.
* The key is resolved from the `keyId` / `keyid` of the signature and only from
  the origin of the actor: a key hosted somewhere else never vouches for an
  actor.
* The `created` and `expires` parameters are honoured; `created` is bounded in
  both directions so it can replace `Date` as the freshness signal.
* A signature that does not cover the host is only accepted for the host the
  actor lives on.

### Other guards

* The body of an inbox delivery is limited to 256 KiB.
* The inbox is rate limited per client address.
* An exact replay of a delivery is dropped (fingerprint of signature, date
  and digest).
* Every activity is claimed once, so a retried delivery is not applied twice.
* Every request to a remote instance goes through the SSRF guard: only public
  http(s) targets, every redirect hop is validated again.

### Private peers

`AP_ALLOWED_PRIVATE_PEERS` allows the federation to talk to a peer that runs
next to the instance (a container on the same machine). The variable is only
honoured when `ENVIRONMENT` is `test` or `development`; in production it has
no effect at all.

### Queue-less development delivery

`AP_DIRECT_DELIVERY=1` delivers and processes activities inside the request
because the local dev server has no queue consumer. It uses the **same
environment gate** as `AP_ALLOWED_PRIVATE_PEERS`: outside `test` and
`development` the binding is ignored. This matters because direct delivery
skips the queue worker's second `parsePublicHttpUrl()` check. `npm run
dev:federation` sets both bindings; production configuration sets neither.

## Database tables

| Table | Content |
|---|---|
| `actor_keys` | The key pair of a local actor |
| `ap_actors` | Cached actor documents of remote instances |
| `ap_followers` | Remote followers of a local account |
| `ap_following` | Remote accounts a local account follows |
| `ap_blocks` | Blocked remote actors |
| `ap_activities` | Activities that were already processed (idempotency) |
| `posts.ap_object_id` | The ActivityPub object id of a received post |

`ap_pool_metrics`, `ap_pool_language`, `ap_actor_rank` and
`ap_discovery_locks` are legacy discovery tables: migration `0158` cleared
their data and no current code reads or writes them. They are kept only so
replayed migrations still work.

## Inbound Notes are hidden mirrors

A remote `Create` Note delivered to a local follower is stored once per
instance, not once per local recipient. The row uses `posts.user_id = ''`
because no local account owns the content; the author is `posts.actor_id`, and
`ap_object_id` is the ActivityPub object id. `ap_object_id` has a unique partial
index, so a Note delivered to several local followers is inserted only once.

These rows are **hidden mirrors**: they are deliberately not surfaced in any
local feed, search result or profile. There is no Federated tab and no remote
profile page any more, and `GET /api/federated/posts` was removed. Inbound
text stays at the stored 200-character limit — nothing is folded in the UI and
no full Note is fetched on expand. The signed federated **actions** remain:
`/api/federated/posts/:id/reply` and `/api/federated/posts/:id/boost` (the
federated actions mounted under `/api`) let a local account reply to or boost a
mirrored public Note; they deliver signed activities to the remote author.

Inbound `Like` and `Announce` are still applied: they update the Fresh/reload
counters on local posts (idempotently, one row per remote actor), and `Undo`
reverses them. No `ap_like` / `ap_announce` notifications are created any more —
those were part of the removed inbound views. Inbound `Delete` and `Update`
activities are acknowledged but not applied.

## Feeds are local-only

For You returns Flaxia posts only. Both server paths
(`GET /api/posts/recommended`, including `client_rank=1`) exclude remote rows
at query time, before scoring, so mirrored Notes cannot consume candidate slots
or block the archive fallback. `presentForYou()` applies the same local-only
filter to the response, and the Svelte timeline applies it again after personal
re-ranking. Global search is local-only as well. The shared rule lives in
`shared/recommendation/mix.ts`.

## Removed: federated discovery pool and ranked feed

The inbound popularity-pool pipeline has been deleted. Gone are:

* `functions/lib/activitypub/ap-pool.ts` and the hourly Outbox sampling cron;
* `functions/lib/activitypub/actor-rank.ts` and the daily ranking cron;
* `functions/api/routes/federated.ts` (`GET /api/federated/posts`) and
  `functions/api/routes/federated-discovery.ts`;
* the `AP_POOL_SEED_DOMAINS`, `AP_POOL_SEED_ACTORS` and
  `AP_POOL_PREFERRED_LANGUAGE` bindings;
* the Federated timeline/tab UI and remote profile views.

Migration `0158_clear_federated_pool_data.sql` deletes all rows from
`ap_pool_metrics`, `ap_pool_language`, `ap_actor_rank` and
`ap_discovery_locks`. The tables themselves stay in place so older deployments
and replayed migrations can still run their DDL; they are no longer read or
written by the app. Notes received from followed actors are stored by the
inbox path as hidden mirrors (above) and are never pruned as pool rows were.

Outbound ActivityPub is unaffected: delivery, the shared/personal inbox,
WebFinger/NodeInfo/actor documents, and the signed reply/boost actions all stay.
Outbound Like/Announce (Fresh/reload) and Undo are unchanged.

## Tests

| Layer | Location | Needs |
|---|---|---|
| Unit | `tests/activitypub-{note,signature,inbox,inbox-handlers,delivery}.test.ts` | nothing |
| Unit | `tests/migration-idempotency.test.ts` (includes the legacy pool tables) | nothing |
| Integration | `tests/activitypub-discovery.test.ts` | `npm run dev:test` |
| Guards | `tests/activitypub-inbox-integrity.test.ts`, `tests/activitypub-delivery-guard.test.ts`, `tests/security-guards.test.ts` | nothing |

```bash
npm run test:group -- activitypub
```

The unit tests run against a real SQLite database that is built from the real
D1 migrations (`tests/helpers/d1.ts`), so a query that does not match the
production schema fails there as well.

The differential test against a real instance (GoToSocial, Mastodon) lives in
`tests/federation/` and is described in `docs/federation-testing.md`.
