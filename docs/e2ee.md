# End-to-End Encryption (Personal Vault)

## Purpose

Protect **personal data stored on the server** — drafts, private notes,
personal settings, and the recommendation profile — so that a database dump, a
curious operator, or a stolen backup does not expose what the user wrote.

Posts and media are **deliberately out of scope**: they are public by design,
federate over ActivityPub, must be indexable by the SSR/vector pipelines, and
must arrive in cleartext to push notifications. Encrypting them would break
the product while protecting nothing that was not already public.

This document is the specification. Code that contradicts it is a bug.

---

## Threat model

| # | Adversary | In scope? | Mitigation |
|---|---|---|---|
| T1 | Someone with a full D1 dump / R2 bucket / backup | ✅ | Only ciphertext and wrapped keys at rest |
| T2 | A passive network observer | ✅ | TLS + no plaintext secrets in requests |
| T3 | An attacker replaying captured API traffic | ✅ | Single-use SRP proofs, session cookies, nonce/IV uniqueness |
| T4 | A stolen/lost **device** | ✅ | Device approval (QR), per-device revocation |
| T5 | The operator reading user data | ✅ | The server never holds a key that can decrypt vault payloads |
| T6 | A compromised Worker / malicious deploy | ⚠️ partial | Server still never stores KEK/VK/`item_key`, but a hostile build can exfiltrate plaintext **as the user unlocks it** |
| T7 | XSS in the main origin | ❌ out of band | CSP + sandboxing; E2EE does not survive same-origin script execution |
| T8 | A user who forgets their password | ✅ | Recovery phrase (the only escape hatch) |
| T9 | Coercion / legal compulsion of the user | ❌ | Out of scope |

**Honest limit (T6):** the browser sends plaintext vault content to be stored
after decrypting it locally. A server that serves modified JavaScript can read
it during that session. E2EE here protects *stored data and backups*, not
against a hostile live build. That is stated openly rather than implied away.

**Recommendation limit:** the encrypted `recommendation_profile` hides the
explicit preference vector, but the interaction events used to build it
(freshs, bookmarks, replies, shares, game dwell) remain server-side by design.
An operator can approximate interests from those events; E2EE does not make
observable behaviour private.

Federated dwell updates stay inside the same boundary: `buildFederatedDelta()`
reads the decrypted profile and public post embeddings in the browser, and only
a clipped, locally noised delta is submitted. The Crowd node never receives the
profile vector or per-event features, and the orchestrator aggregates deltas by
`sampleCount` rather than raw behaviour.

---

## Key hierarchy

All cryptographic operations run **client-side**. The server stores opaque
byte strings and never derives, unwraps, or validates key material.

```
password ──PBKDF2-SHA256(600k, salt)──► KEK ─┐
recovery phrase ──PBKDF2-SHA256(600k, salt_r)──► REK ─┤─wrap─► VK (vault key, random 32 B)
device key D (non-extractable CryptoKey, IndexedDB) ─┘
                                                              │
                                                              └─wrap─► item_key[i] (random 32 B)
                                                                            │
                                                                            └─AES-GCM─► payload[i]
```

- **KEK** — derived from the password. Never stored, never sent.
- **REK** — derived from the BIP-39 recovery phrase. Independent of the
  password, so a password change does not invalidate recovery.
- **D** — per-device, generated locally, marked `extractable: false` so page
  script cannot read it out of IndexedDB. It only ever wraps/unwraps.
- **VK** — the vault root. Wrapped under KEK, REK, and each approved device's
  D. This is what makes the scheme *stateless envelope*: every unlock path
  converges on VK without a ratchet state.
- **item_key[i]** — one per vault item, wrapped by VK. Enables rotation
  without touching ciphertext.
- **payload[i]** — the item body, AES-256-GCM under `item_key[i]`.

### Why two layers under VK

Rotating VK must invalidate every device that still holds the old one (device
revocation). If payloads were encrypted directly under VK, revocation would
require re-encrypting every body. With `item_key` in between, revocation
re-wraps `item_key` rows only — bodies are never rewritten. Past incidents in
this repo (migrations `0076`, `0078`, `0081`) all trace back to key/state
handling that was rewritten in place; this layout makes the expensive,
error-prone operation unnecessary.

---

## Storage (D1)

Post drafts, private notes, and the personal recommendation profile use the
same per-item encryption format as vault items. Their item payloads and item
keys are encrypted in the browser before being sent to D1. The server may see
the item kind and timestamps, but never the text or the preference vector.
The recommendation profile is the singleton item `reco-profile-v1` with kind
`recommendation_profile`; the browser rebuilds it from
`GET /api/recommendations/profile-sources` and ranks public candidate
embeddings locally. Theia stores provider credentials (`theia_provider_credential`)
and long-term memories (`theia_memory`) as vault items of those kinds; both are
in the server kind allowlist, and the server sees only ciphertext plus metadata.
Legacy composer drafts are moved from localStorage into the vault after
the vault is unlocked, then their plaintext localStorage copies are removed.
Vault item requests are bounded to 200 rows and 5 MB of ciphertext per account;
each payload is limited to 128 KB.

Theia chat thread sync uses a dedicated `theia_sessions` table rather than
`vault_items`: encrypted thread snapshots exceed the vault's 128 KB item
payload cap and must not consume the shared 200-row / 5 MB item budget. The
browser serializes each thread (title, timestamps, archive flag and event-log
snapshot) and seals it with `encryptVaultItem()` — a per-thread item key wrapped
under VK, AES-256-GCM with the thread id as AAD — and uploads only
`item_key_wrapped`, `payload` and `vk_version`. Rows have no plaintext metadata
columns (no title/text/events), and request handlers never decrypt or log
payloads. PUT/DELETE require ownership by `user_id` and the account's current
`vault_keys.vk_version` (409 `vault_key_changed` if stale); an optional
`base_updated_at` optimistic check returns 409 `conflict` when another device
wrote later. Per-account limits are 200 sessions, 1,000,000 payload wire chars
per row (well below D1's ~2 MB row limit; over-cap PUT returns 413
`payload_too_large` before any D1 write) and 12,000,000 chars total. `GET
/api/theia/sessions?keys=1` returns only the wrapped-key inventory
(`id`, `item_key_wrapped`, `vk_version`) for VK rotation without transferring
ciphertext payloads. Every VK rotation path (`PUT /api/vault/keys` and
`POST /api/vault/keys/revoke-device`) requires the complete Theia session
key inventory in `theia_session_keys` (`id`, new `item_key_wrapped`, and
`item_key_wrapped_before`) and updates every `theia_sessions` row, its
`vk_version` and `item_key_wrapped`, atomically with the envelope; a missing,
incomplete or stale inventory rejects the rotation without changing anything.
Rows created before this rule could in theory still carry an old `vk_version`;
no post-fix rotation can leave one behind. Merge is last-write-wins by the encrypted
`updatedAt`: local-only threads upload, remote-only download, and when both
sides changed since the last sync the losing copy is preserved as an archived
local duplicate. A mismatched VK pauses sync in an "unlock again" state rather
than overwriting with an old key. Delete removes the server row best-effort;
this revision has no deletion tombstones.

Browser-local Studio projects also use the same format: project payloads are
encrypted in the browser before IndexedDB stores them. Studio keeps no plaintext
files in IndexedDB. The local item key is re-wrapped when VK rotates. Files
passed from Studio to the post composer stay in tab memory during navigation.
```sql
vault_keys(user_id PK, salt,                                  -- password path (KEK)
           recovery_salt,                                     -- recovery path (REK)
           kdf_params, wrapped_vk, recovery_blob,
           vk_version, created_at, updated_at)
device_keys(id PK, user_id, label, state,                    -- pending → active
           peer_pub, approved_pub, wrapped_vk,               -- QR handshake
           created_at, expires_at, last_seen_at)
vault_items(user_id+id PK, item_key_wrapped, payload,         -- AES-GCM output
            kind, vk_version, created_at, updated_at)
theia_sessions(user_id+id PK, item_key_wrapped, payload,      -- AES-GCM output
               vk_version, created_at, updated_at)
```

Migrations `0091_add_vault.sql` (tables), `0092_pairing_devices.sql`
(pairing columns), and `0161_theia_sessions.sql` (Theia thread sync).

### Auth-owned storage

When `AUTH_AUTHORITY_MODE=flaxia-auth`, Flaxia's `/api/vault/*` routes are a
thin proxy to Flaxia Auth's `/api/flaxia/vault` bridge; the browser keeps the
same URLs and session cookie. Auth stores the envelope, devices and items, and
applies a `vault_kek` rewrap in the same transaction as a password change.
Rows still present in Flaxia D1 are copied once through
`/api/flaxia/vault/import` on the first Vault request and removed only after
Auth confirms the identical envelope. The import carries only wrapped
ciphertext, and a conflicting envelope is rejected instead of overwritten.
A password change advances `vk_version` (and the item versions) at Auth even
though VK itself is unchanged; the acting browser refreshes its in-memory
version after the change so later item writes are not rejected as stale.

- `salt` and `recovery_salt` are independent, so a user who picks their
  password as their recovery phrase still gets two separate paths rather than
  one duplicated envelope.
- `kdf_params` (JSON) travels with the row so the KDF can be strengthened later
  without a flag day: the parameters that produced the stored `wrapped_vk` are
  the parameters the client must use to reopen it. The server allowlists the
  shape (`isValidVaultKdfParams`) but never runs it. The allowlist is an
  **integer** iteration count in **100 000 – 10 000 000**: the floor keeps a
  downgraded envelope expensive to brute-force, the ceiling keeps a hostile or
  corrupted row from pinning a client inside PBKDF2 — JSON can even carry
  `1e999`, which parses to `Infinity`, and the integer check rejects that too.
  The client re-checks the same bounds **before** deriving, so a malformed
  envelope fails immediately instead of inside a KDF run, and the UI reports it
  as a broken row — never as a wrong password.
- `wrapped_vk` / `recovery_blob` / `item_key_wrapped` / `payload` each carry
  their own IV in the canonical `base64(iv).base64(ct)` form.
  **IVs must never be reused with the same key** (migration `0076` exists
  because they once were).
- `vk_version` increments on rotation; it is the id used to detect a client
  holding a stale VK. `PUT /api/vault/keys` rejects a mismatched
  `vk_version` instead of overwriting what it cannot reproduce.
- Device records in IndexedDB bind their wrapped VK to the `vk_version` they
  were saved under (`vkVersion`). Auto-unlock refuses a stored version that
  differs from the server's current `vk_version` (legacy records without one
  are mismatches too) and drops the stale wrap, so the device stays locked and
  falls back to a one-time password unlock, which saves the fresh VK with the
  current version. Enable, password unlock, pairing adoption and device-rotate
  all persist the matching version.
- Pairing approval is version-bound as well: the approver sends `vk_version`
  and `POST /api/vault/devices/:id/approve` requires it to equal the account's
  current `vault_keys.vk_version`, rejecting stale keys with **409
  `pairing_stale_key`** without activating the pairing. The approver client
  also re-checks its in-memory version against `GET /api/vault/keys` before
  wrapping. `device_keys` has no `vk_version` column (no migration); the
  approve-time compare plus the joiner's `GET /api/vault/keys` check narrows
  the race, and a rotation landing between approve and adopt leaves the joiner
  requiring a password unlock rather than trusting a stale VK.
- `vault_items.id` is generated by the client and is the AAD of both crypto
  layers, so a payload cannot be moved to another row.
- `theia_sessions.id` is the client thread id (`[A-Za-z0-9_-]{8,80}`) and the
  AAD of both crypto layers; the table stores no plaintext title/event columns,
  and PUT/DELETE enforce `user_id` ownership plus the current
  `vault_keys.vk_version`.
- `device_keys` rows hold **public** ephemeral keys plus one handoff blob. The
  blob is wrapped under an X25519 shared secret whose two private halves are
  discarded the moment pairing finishes, so afterwards the row is inert — it is
  kept only as a revocation record, and a database dump of it opens nothing.
  Vaults are provisioned automatically by Auth's signup/login UI before a
  Flaxia browser device exists, so the first password unlock registers this
  browser device under a client-chosen id via `POST /api/vault/devices/self`
  (empty key fields): without that row there would be no record to revoke for
  the first device, which is exactly the case threat T4 cares about.

---

## API

| Endpoint | Purpose | Proof |
|---|---|---|
| `GET /api/vault/keys` | Fetch the envelope + device list to unlock | session |
| `POST /api/vault/keys` | Provision the vault (409 if one exists); Auth's signup/login UI calls this automatically. Optional `device_id`/`device_label` self-registers the enabling device | `current_srp` |
| `PUT /api/vault/keys` | Rotate the whole envelope (bumps `vk_version`); requires the complete Theia session key inventory | `current_srp` + `vk_version` + `theia_session_keys` |
| `GET /api/vault/items` | Fetch item-key inventory for VK rotation; omits payloads | session |
| `GET /api/vault/items?kind=…` | Fetch one kind's ciphertext rows for the unlocked client | session |
| `PUT /api/vault/items/:id` | Create or replace one encrypted item; rejects stale `vk_version` | session + `vk_version` |
| `DELETE /api/vault/items/:id` | Delete one encrypted item | session + `vk_version` |
| `DELETE /api/vault/items?kind=…&vk_version=…` | Delete a collection of the caller's items | session + `vk_version` |
| `PATCH /users/me/password` | Swap verifier **and** re-wrap VK atomically | `current_srp` + `vault_kek` |
| `POST /api/vault/devices/self` | Register this browser device after a password unlock (idempotent; no key material) | session |
| `POST /api/vault/devices` | Start a pairing → `{ id, expires_at }` (`ttl_seconds` 1–600) | session |
| `GET /api/vault/devices` | List devices — ids, labels, states; never blobs | session |
| `GET /api/vault/devices/:id` | Joiner poll: `pending` → `active` or `expired` | session |
| `POST /api/vault/devices/:id/approve` | Hand VK to the joiner; requires current `vk_version` (409 stale/reused, 410 expired) | session + QR + `vk_version` |
| `DELETE /api/vault/devices/:id` | Revoke a device | session |
| `POST /api/vault/keys/revoke-device` | Revoke paired devices and rotate VK while re-wrapping every item key and Theia session key | `current_srp` + `vk_version` + full item-key + Theia session-key snapshots |

If an account has `vault_keys` and the password change omits `vault_kek`, the
request fails with **409 `vault_rewrap_required`** — an envelope left wrapped
around the old password would be unreachable afterwards. If no vault exists,
sending `vault_kek` fails with 400 rather than silently creating rows.
`vault_kek.vk_version` is required and must match the envelope the client
unwrapped. The transaction checks it again before changing the verifier or
envelope; a concurrent vault rotation fails with 409 instead of replacing the
new VK with a stale copy.

Device revocation with VK rotation includes every item's previous wrapped key
alongside its new wrap, and the same complete inventory for every
`theia_sessions` row (`id`, `item_key_wrapped`, `item_key_wrapped_before`).
The server checks that both inventories still match inside the envelope update;
if an item or Theia session changed while the client was rewrapping keys, it
returns 409 without changing the envelope, item keys, session keys or device
rows. `PUT /api/vault/keys` applies the same complete `theia_session_keys`
inventory check and rewrap atomically with its `vk_version` bump.

### Pairing a second device

1. The joiner (new device) generates an **ephemeral** X25519 keypair and
   `POST /api/vault/devices` with its public half → `{ id }`.
2. It displays `flaxia-vault://pair/<id>#<base64(peer_pub)>` as a QR code and
   polls `GET /api/vault/devices/<id>` until the state leaves `pending`.
3. An already-unlocked device scans that QR, confirms its in-memory VK version
   matches the server's current `vk_version`, derives
   `HKDF-SHA256(X25519(approver, joiner), info = "flaxia.vault.pair.v1:<id>")`,
   wraps VK under it, and `POST`s `{ approved_pub, wrapped_vk, vk_version }`.
4. The joiner opens the blob with its own secret, stores VK under its
   non-extractable device key (IndexedDB), and **both ephemeral private keys
   are discarded** — so the stored blob can never be opened again, by anyone.

The pairing id is mixed into both the KDF info and the AAD, so a blob cannot be
replayed into another pairing session. Approving needs only a session because
the scan is the second factor: the code is displayed on the very device being
added, so a stolen session can neither read VK nor complete a pairing without
physical access to that screen. The recovery phrase remains the way back in
when a device is lost without ever being paired.

---

## Operations

| Operation | Client does | Server sees |
|---|---|---|
| Provision vault (automatic) | Auth's signup/first-password-login UI derives KEK, generates VK + 24-word BIP-39 recovery phrase (also enrolled as the account recovery code), wraps VK under the password and the phrase. There is no separate "enable vault" screen | `salt`, `kdf_params`, `wrapped_vk`, `recovery_blob` + SRP proof |
| Register this device | First password unlock in Flaxia calls `POST /api/vault/devices/self` with the client-chosen local id/label; the wrapped VK stays in IndexedDB | `id`, `label` |
| Unlock (reload) | Uses device key D to unwrap VK | nothing new |
| Unlock (new device) | Shows a QR (id + ephemeral public key); approver wraps VK under X25519+HKDF; joiner polls, opens it, discards both ephemerals | `label`, `peer_pub`, `approved_pub`, `wrapped_vk` — no secret |
| Unlock (password) | Derives KEK, unwraps VK | nothing |
| Recovery | Derives REK from phrase, unwraps VK, then re-establishes KEK/devices | nothing |
| Password change | Re-derives KEK, re-wraps **VK only** — atomically in the same `PATCH /users/me/password` | new `wrapped_vk` (opaque) |
| Save a draft, private note, or recommendation profile | Encrypts the value and its item key in the browser before storage | item kind, id, ciphertext, wrapped key |
| Device revoke | Generates a new VK, re-wraps every `item_key`, re-wraps own paths; other device rows deleted | n wrapped keys, no bodies |
| Account with vault, no re-wrap | **Rejected (409)** — the vault would be orphaned | — |

Vault provisioning requires an **SRP account**: without a verifier there is no
way to prove the password, and the vault's threat model assumes the password
never reaches the server. Auth provisions it at signup and on the first
password login for an account that has no vault yet; Settings only unlocks the
vault and manages devices.

---

## Prohibitions

1. **The server must never receive** a password, KEK, REK, VK, `item_key`, or
   a recovery phrase — in any endpoint, including debug and test routes.
2. **No server-side escrow.** An earlier messenger implementation stored
   server-held keys and was deleted for it (`3bf1e18`). Do not reintroduce it.
3. **No `allow-same-origin` on iframes**, ever. Vault UI never renders inside
   the content sandbox.
4. **No plaintext password on the wire.** Registration, login, password
   change, email change and vault unlock all use SRP proofs. The legacy
   `POST /api/auth/login` exists only for pre-SRP accounts and is deleted when
   `GET /api/admin/auth-migration` reports `cutoff_reached`.
5. **No cryptographic primitives written ad hoc**: AES-GCM via WebCrypto,
   PBKDF2 via WebCrypto, X25519/HKDF via `@noble/*`, BIP-39 wordlists via
   `@scure/bip39`.
6. **No key/state updated in place without a version counter** (`vk_version`,
   `users.srp_kdf`). A client holding stale state must fail loudly, not
   silently decrypt the wrong thing.

---

## Authentication KDF (the vault's prerequisite)

The SRP verifier `v = g^x` commits to `x = KDF(password, salt)`, so a D1 dump
is dictionary-attacked offline. Only the client derives x (the server compares
v), so raising its cost is free server-side.

| id | derivation | status |
|---|---|---|
| `sha256-v1` | `SHA-256(salt ‖ password)` — 1 hash/guess | existing accounts, labelled by migration `0090` |
| `pbkdf2-600k-v2` | `PBKDF2-SHA256(password, salt, 600000)` | all new/re-derived verifiers |

The id is stored per user (`users.srp_kdf`), returned by `/login/start` and
`/reauth/start`, and validated as an **allowlist** — a client cannot register
an account with a cheap KDF. New ids (e.g. an Argon2id variant) can be added
without coordination because the id *is* the version.

Migration to v2 happens at every moment the browser legitimately holds the
password: legacy login (auto-upgrade), password change, and vault enable.

---

## Tests

| Suite | Covers |
|---|---|
| `tests/srp-kdf.test.ts` | v1/v2 handshakes, cross-version rejection, KDF allowlist |
| `tests/srp-copy.test.ts` | `src/lib/srp.ts` and `functions/lib/srp.ts` stay byte-identical |
| `tests/srp.test.ts`, `tests/srp-auth-e2e.test.ts` | protocol + server integration |
| `tests/password-policy.test.ts` | 8–128 rule now enforced client-side |
| `tests/vault-primitives.test.ts` | fixed test vectors for every vault primitive — including published PBKDF2-HMAC-SHA256 vectors — plus KDF window abuse, pre-derivation envelope shape rejection, tamper/column-swap coverage, and the five-context AAD matrix |
| `tests/vault-pairing.test.ts` | RFC 7748 / HKDF vectors, independent blob open, QR parsing |
| `tests/vault.test.ts`, `tests/vault-devices.test.ts` | envelope API + the full two-device handshake over HTTP — hostile values (salts, KDF params, `1e999`, `vk_version`), single-use proof replay, TTL clamp, 10-device cap |
| `tests/vault-session.test.ts` | unlock outcome classification (wrong/network/malformed/ok), enable round-trip with device self-registration, re-wrap refusal paths |
| `tests/vault-devices.test.ts` | pairing handshake, limits, and first-unlock self device registration |
| `tests/security-guards.test.ts` | static guards (escrow, sandboxing, constant-time verify) |


### Cancelling a pairing vs revoking an active device (#103)

`DELETE /api/vault/devices/:id` only cancels **pending** QR pairings.
It rejects an **active** device with HTTP 403 even for authenticated sessions.
Active device revocation requires the SRP password proof and atomic vault-key
rotation provided by `POST /api/vault/keys/revoke-device`; never use direct
row deletion as a shortcut for an active device.

### QR possession check during approval (#102)

The approver must supply both the ephemeral approver public key
(`approved_pub`, A) and the scanned joiner QR public key (`peer_pub`, B)
when calling `POST /api/vault/devices/:id/approve`. The server verifies that
B matches the original pairing row, including in the conditional update.
These are **different** X25519 public keys; they must never be compared with
each other. The joiner uses A to unwrap the handoff. The server does not return
B in the pending-pairing polling/list APIs to avoid providing it to a party
holding only a stolen session.
