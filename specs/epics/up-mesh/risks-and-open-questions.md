# up-mesh: risks and open questions

Each risk has its mitigation; each open question has the default this plan
takes if the owner does not choose otherwise.

## Risks

**MS-A. iOS stops the mesh in the background.** iOS suspends a WebView's
JavaScript soon after the app leaves the screen, and limits BLE advertising
in the background (service UUIDs move to the overflow area, scanning slows).
A pocketed iPhone may relay poorly.
*Mitigation:* declare `bluetooth-central` and `bluetooth-peripheral`
background modes; MS-7 measures what still works with the screen off. If
relaying stops, MS-11 moves the relay store and BLE forwarding into native
Swift (packets stay opaque to it: it never needs keys) and keeps delivery in
JavaScript. This is the biggest unknown in the epic and it is measured in
MS3, not assumed.
*Outcome:* the page is suspended, as feared, so MS-13 built the fallback:
a Swift relay (`apps/mobile/ios/UpMeshCore`) that takes the Bluetooth links
while Up is off screen. The phone measurement is still to do.

**MS-B. The messenger doesn't export statically.** Middleware nonces,
server components or dynamic routes in `(up)` may resist `output: "export"`.
*Mitigation:* this is the MS1 gate. Fallback: a small Vite entry that mounts
the same client components, and leaves Next for the web.

**MS-C. Revocation is slow offline.** A stolen phone keeps a valid credential
until its expiry or until someone carries in a newer offline pack.
*Mitigation:* 14-day expiry; packs gossip between phones (`pack-gossip`
packets carry the newest revocation list, signed by the server); the content
is still protected by libsignal, and revoking a device on the server also
stops it receiving any new online message. *Default:* 14 days, a setting
later if workspaces want shorter.

**MS-D. First offline messages without a one-time prekey.** Weaker forward
secrecy for that first message (design §5).
*Mitigation:* signed prekeys rotate (UP2 already does), and the session
ratchets normally from the reply on. Online first messages are unchanged.

**MS-E. Battery.** Continuous BLE scanning and advertising drains phones.
*Mitigation:* duty-cycled scanning, a mesh switch in Settings (on by
default only when the server is unreachable, open question MS-Q2), and a
measured budget in MS-11.
*Outcome:* the switch is MS-14's Mesh page, with a switch for each radio and
for relaying too. The default stays on whenever Up is open (MS-Q2's outcome),
so the battery saving is the person's choice, not the default. The measurement on phones is still to do.

**MS-F. Group membership changes offline.** Sender-key state changes need
fresh distribution messages to every member; offline they may arrive late or
out of order.
*Mitigation:* membership changes stay online-only in this epic; a group
created online works offline.

**MS-G. No downward bridge.** An offline phone only gets server-side mail
when it is online itself.
*Mitigation:* accepted. Downward bridging would need a "mailbox delegate"
the server trusts to fetch someone else's mail, which is a new authorisation
model. Worth its own design if the field needs it.

**MS-H. Flooding and abuse by a member.** A member's phone (or a
compromised one) can flood the mesh.
*Mitigation:* per-link rate limits, TTL ≤ 7, relay-store caps, and a phone
drops links that exceed them; the credential names the device, so the owner
can revoke it.

**MS-I. Store review.** Apps that use Bluetooth and local network need clear
permission texts; App Store review may question a messaging app without
moderation.
*Mitigation:* permission strings written in MS-3/MS-7; Up is invite-only to
closed groups and has report-and-leave already. LN-3's privacy policy needs a
paragraph on the mesh.

**MS-J. Device testing in CI.** No CI runner has Bluetooth or two phones.
*Mitigation:* the protocol is proven in `packages/mesh`'s simulated network;
native transports are proven on real phones, with the steps and results
written in each PR. CI builds the apps and runs the WebView suite on the
static bundle.

## Open questions (with defaults)

**MS-Q1. Who may join a mesh?** *Default:* members of the same workspace
only. Alternative: any Up user nearby, bitchat-style, for an open "nearby"
room. That is a different product promise and would be its own epic.

**MS-Q2. Is the mesh always on?** *Default:* on whenever the app is open and
the server is unreachable, and on demand from the mesh pill when it is
reachable. Alternative: always on, for relaying for others (better
coverage, worse battery).
*Outcome (MS-14):* as built since MS-6 the mesh is on whenever Up is open,
with a connection or without: that is what lets a phone with signal bridge
and relay for neighbours who have none. That stays the default. The person
can restrict it in Settings → Mesh: only with no connection (saves battery;
with signal the phone carries nothing for others), or off.

**MS-Q3. May a phone relay for a workspace it is not in?** *Default:* no:
meshes are per workspace and a stranger's phone does not relay. This shrinks
coverage in a crowd; it also means no outsider learns even that a
workspace's mesh exists.

**MS-Q4. iOS and Android both from MS1?** *Default:* yes. Up's groups mix
phones, and a one-platform mesh would not demonstrate the point.

**MS-Q5. Native push in this epic?** *Default:* yes (MS-12), because a
native app without push is worse than the PWA online. It needs the owner's
Apple and Google accounts.

**MS-Q6. App name and bundle id.** *Default:* "Up", `com.sourceplane.up`.
