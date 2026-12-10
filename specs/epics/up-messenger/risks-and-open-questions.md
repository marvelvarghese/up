# up-messenger — risks and open questions

Each entry is a letter, a title, and a state: **RISK** (open, with a
mitigation), **RESOLVED** (decided; say what and why), **ACCEPTED** (a cost we
carry knowingly), **SETTLED** (decided for now; revisit on a stated cadence).

## UP-A — libsignal has no WebAssembly build (RESOLVED in UP1)

Signal ships libsignal for Java, Swift and Node. The Node package
(`@signalapp/libsignal-client`) is a native add-on loaded through
`node-gyp-build`, so it runs in neither a browser nor a Worker. We have to
build the Rust crate to WebAssembly ourselves.

Resolved by UP1 (UP-2): `libsignal-protocol` at tag `v0.109.2` builds for
`wasm32-unknown-unknown` and runs. PQXDH, the double ratchet, the safety
number and sender keys all execute in the browser and in Node
(`packages/crypto`). The fallback, `vodozemac`, was not needed. What the
build needed, for the record:

- **`rand`**: both getrandom 0.3 and 0.4 are in the tree; each needs its
  `wasm_js` feature and `--cfg getrandom_backend="wasm_js"`.
- **the clock**: `SystemTime::now()` panics on this target. Only one function
  on our path reads it (`KyberPreKeyRecord::generate`); the wrapper builds
  that record by hand and passes the time in from JavaScript everywhere else.
- **`rayon`**: only sealed sender's multi-recipient encrypt uses it, which Up
  does not call (UP-F), so it never spawns a thread.
- **`protoc`** at build time, for libsignal's prost build script.

What remains of the risk is UP-B: the next tag may not build the same way.
The round-trip tests and the reproducible-build check are the gate.

## UP-B — libsignal is unsupported outside Signal (ACCEPTED)

Its README says so, and that APIs change without notice. We pin a tag, wrap it
behind `packages/crypto` so the rest of the code never imports it directly,
and upgrade on purpose with the round-trip test as the gate.

## UP-C — AGPL-3.0 (RESOLVED, pending the owner's yes)

libsignal is AGPL-3.0. The client links it, so the client's source must be
offered to everyone who uses it. The server does not link it, but splitting
licences inside one repository is more trouble than it is worth.

Decision: the Up repository is public and AGPL-3.0, with an About panel
linking to the exact commit that is running. This needs the owner's agreement
before the repository is created, because it cannot be quietly undone.

## UP-D — the server delivers the code that guards against the server (ACCEPTED)

A web client downloads its JavaScript and WebAssembly from us on every load.
A compromised deploy could ship code that leaks keys, which a native app
installed from a store makes much harder. This is the standing weakness of
every web-delivered encrypted messenger.

Limits on the damage: strict CSP, no third-party scripts, integrity hashes, a
public repository and a build hash a member can compare. The product copy must
say "end-to-end encrypted" without claiming parity with Signal's apps. A
packaged desktop shell is the real fix and is a later epic.

## UP-E — keys live in browser storage (RISK, mitigated)

Browsers can evict IndexedDB, and a member can clear site data. That destroys
the device: its sessions and its history.

Mitigation: request persistent storage on first run; device linking in UP4
gives a second copy of the identity; re-registering works but raises the
changed-identity banner for everyone who talks to that member. Until UP4, a
member has one device and no recovery, and the first-run screen says so.

## UP-F — the server sees metadata (ACCEPTED)

Who is in a conversation, who sent an envelope to which device, when, and how
large. Signal hides much of this with sealed sender and zero-knowledge groups;
those need parts of libsignal and server machinery far beyond this epic. For a
closed workspace whose owner already knows the member list, this is a fair
first trade. It is stated in the privacy page.

## UP-G — R2 needs a wider Cloudflare token (RISK, mitigated)

The standard deploy token cannot create R2 buckets, and the port skill marks
R2 as unproven live. UP5's attachment half waits on an R2-scoped token from
the owner; its push half does not.

## UP-H — one Durable Object per device (RISK, low)

Cost and limits scale with active devices, not messages. Hibernating sockets
keep idle devices free. Groups are capped at 100 members so one send is at
most a few hundred object calls; a larger cap needs a queue between the send
route and the mailboxes.

## UP-I — nobody can moderate content (ACCEPTED)

The server cannot read messages, so abuse handling is membership: an admin
removes a member, the workspace owner removes an account. Closed groups make
this sufficient; a public network would not be, which is one reason Up is
not one.

## UP-J — looking like WhatsApp without copying it (RESOLVED)

The owner wants the UI close to WhatsApp. Layout and interaction conventions
(two panes, a chat list with previews and unread pills, bubbles with ticks,
date chips, a linked-devices screen) are shared by every chat app and are
free to use. WhatsApp's name, logo, green, wallpaper art and icons are its
brand and are not.

Decision: Up follows the conventions listed in design §3 and carries its own
mark and an indigo accent. Three WhatsApp habits are left out on purpose:
"last seen", the "online" dot, and empty tabs for features Up does not have.

## UP-K — the name "Up" (ACCEPTED, the owner's choice)

Two letters and a common word: it cannot be searched for, the obvious domains
and store names are taken, and an Australian bank app already trades as Up.
None of that blocks a closed-group tool reached by link. The repository is
`up`, and the domain and the workspace slug are checked at preflight; if
either is refused, the fallback is `upchat` for the address only.

## UP-L — cryptography notice (open, the owner's call)

Signal's repositories carry a US export notice for cryptographic software; a
public open-source repository is the usual basis for the exemption. This is
not legal advice. "Uses the Signal Protocol" as a factual description is
common practice, but the product must not imply Signal's endorsement.

## UP-M — the baseline's identity worker was public (RESOLVED)

Found while building UP2. Every bounded-context Worker of the baseline sets
`"workers_dev": false` for stage and prod; `apps/identity-worker` did not, and
answered on `up-identity-worker-{stage,prod}.cookpool.workers.dev`. Its
API-key routes take the acting user from the `x-actor-subject-id` header,
which is sound only when the caller is the edge. So anyone who knew a member's
user id and a workspace id could have listed, created or revoked that
workspace's API keys as that member, without a session. A messenger shows
every member every other member's user id, so the precondition was about to
become ordinary.

Resolved by UP-6:

- the template sets `workers_dev: false` and `preview_urls: false` in both
  environments; nothing depended on the address (the edge uses a service
  binding, OAuth callbacks are built on the edge's origin);
- identity-worker and membership-worker refuse any request that arrives on a
  `workers.dev` hostname, so the hole stays shut if the flag is flipped back;
- `tests/api-edge/src/fleet-exposure.test.ts` fails a pull request that makes
  any Worker other than `api-edge` and `web-console-next` public.

Not known: whether the address was ever used this way. The Worker's logs were
not examined in this task. The fix is live only once the merge has deployed;
the check is that both addresses answer 404. Left open: the other ten private
Workers rely on `workers_dev: false` alone (IMPLEMENTATION-STATUS.md has the
table).

## UP-N — profile photos and about lines are visible to the server (ACCEPTED)

Added with UP7 (task UP-9). A member's profile photo and about line are NOT
end-to-end encrypted. The server stores them in D1 and serves them to every
member of a workspace the person belongs to, as WhatsApp does with profile
photos for contacts. Whoever runs the server, or reads its database, can see
every member's picture and about line.

Why we carry it: encrypting a photo to every member device and re-encrypting
it whenever someone joins is the same machinery as a group key, for a picture
the person chose to show their whole workspace anyway. Messages and Status
stay end-to-end encrypted; this is the only content the server can read.

Limits on it: a photo is at most 64 KiB, a WebP or JPEG whose magic bytes the
server checks; it is served only to someone who shares the workspace named in
the URL with its owner (404 to anyone else), with `Cache-Control: private`;
it goes when the person deletes it or their account. The about line is at most
140 characters of plain text. The client should say plainly, where a person
sets either, that other members can see it and the server stores it. A person
who has left a workspace may keep, for up to a day, a copy of a photo their
browser had already fetched.
