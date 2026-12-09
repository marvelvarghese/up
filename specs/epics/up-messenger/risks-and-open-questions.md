# up-messenger — risks and open questions

Each entry is a letter, a title, and a state: **RISK** (open, with a
mitigation), **RESOLVED** (decided; say what and why), **ACCEPTED** (a cost we
carry knowingly), **SETTLED** (decided for now; revisit on a stated cadence).

## UP-A — libsignal has no WebAssembly build (RISK, mitigated)

Signal ships libsignal for Java, Swift and Node. The Node package
(`@signalapp/libsignal-client`) is a native add-on loaded through
`node-gyp-build`, so it runs in neither a browser nor a Worker. We have to
build the Rust crate to WebAssembly ourselves.

What was checked on 2026-12-10, from the crate manifests, without compiling:
`libsignal-protocol`, `libsignal-core` and `signal-crypto` depend only on
pure-Rust cryptography (RustCrypto, `curve25519-dalek`, `libcrux-ml-kem`,
`spqr`). BoringSSL appears elsewhere in the workspace, not in these three.
Two dependencies need attention on `wasm32`: `rand` (needs the browser
entropy source wired) and `rayon` (must fall back to single-threaded). Five
community `libsignal-wasm` repositories exist; none has a star or a release,
so none is a dependency we would take.

Mitigation: UP1 is this spike and nothing else, time-boxed to two days.
Fallback if it fails: `vodozemac`, Matrix's Rust implementation of the same
double-ratchet family (Apache-2.0, with JavaScript bindings). The server
design in UP2–UP5 does not change, because the server never sees the protocol.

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
