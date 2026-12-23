import { MESSAGING_ERROR_CODES, MESSAGING_LIMITS, ORGANIZATION_ACTIONS } from "@saas/contracts";
import {
  MAILBOX_CLOSE_CODES,
  MAILBOX_FRAME_VERSION,
  MAILBOX_PING_FRAME,
  MAILBOX_PONG_FRAME,
  MAILBOX_SUBPROTOCOL,
  MAILBOX_TICKET_SUBPROTOCOL_PREFIX,
} from "@saas/contracts/messaging";
import type {
  MailboxClientFrame,
  MailboxServerFrame,
  PreKeyBundle,
  RegisterDeviceRequest,
  SendMessageRequest,
} from "@saas/contracts/messaging";

describe("contracts: messaging", () => {
  it("states the key sizes libsignal produces", () => {
    // 0x05 type byte + 32 bytes; 0x08 type byte + 1568 bytes; 64-byte signatures.
    expect(MESSAGING_LIMITS.identityKeyBytes).toBe(33);
    expect(MESSAGING_LIMITS.ecPublicKeyBytes).toBe(33);
    expect(MESSAGING_LIMITS.kyberPublicKeyBytes).toBe(1569);
    expect(MESSAGING_LIMITS.signatureBytes).toBe(64);
  });

  it("states the id ranges and upload limits", () => {
    expect([MESSAGING_LIMITS.minRegistrationId, MESSAGING_LIMITS.maxRegistrationId]).toEqual([1, 16380]);
    expect([MESSAGING_LIMITS.minKeyId, MESSAGING_LIMITS.maxKeyId]).toEqual([1, 2 ** 31 - 1]);
    expect(MESSAGING_LIMITS.maxKeysPerUpload).toBe(200);
    expect(MESSAGING_LIMITS.maxDeviceNameLength).toBe(64);
    expect(MESSAGING_LIMITS.lowOneTimePreKeyThreshold).toBe(20);
  });

  it("names the error codes the surface adds", () => {
    expect(MESSAGING_ERROR_CODES).toEqual({
      IDENTITY_KEY_MISMATCH: "identity_key_mismatch",
      DEVICE_LIMIT_REACHED: "device_limit_reached",
      DEVICE_NUMBERS_EXHAUSTED: "device_numbers_exhausted",
      PREKEY_ID_CONFLICT: "prekey_id_conflict",
      DEVICE_LIST_MISMATCH: "device_list_mismatch",
      SENDER_DEVICE_INVALID: "sender_device_invalid",
      DIRECT_CONVERSATION_IMMUTABLE: "direct_conversation_immutable",
      CONVERSATION_FULL: "conversation_full",
      LAST_ADMIN: "last_admin",
      DELIVERY_INCOMPLETE: "delivery_incomplete",
    });
  });

  it("states the limits of conversations, sends and mailboxes (UP3)", () => {
    expect([MESSAGING_LIMITS.minConversationMembers, MESSAGING_LIMITS.maxConversationMembers]).toEqual([2, 100]);
    expect(MESSAGING_LIMITS.maxCiphertextBytes).toBe(64 * 1024);
    expect(MESSAGING_LIMITS.maxEnvelopeType).toBe(255);
    expect(MESSAGING_LIMITS.maxEnvelopesPerSend).toBe(1000);
    expect(MESSAGING_LIMITS.maxSendBodyBytes).toBe(4 * 1024 * 1024);
    expect(MESSAGING_LIMITS.maxAckIds).toBe(1000);
    expect(MESSAGING_LIMITS.envelopeRetentionDays).toBe(30);
    expect(MESSAGING_LIMITS.maxPendingEnvelopesPerMailbox).toBe(10_000);
    expect(MESSAGING_LIMITS.consumedPreKeyRetentionDays).toBe(7);
    // The brief's ceiling: a socket ticket lives at most thirty seconds.
    expect(MESSAGING_LIMITS.socketTicketTtlSeconds).toBeLessThanOrEqual(30);
    // libsignal device ids.
    expect([MESSAGING_LIMITS.minDeviceNumber, MESSAGING_LIMITS.maxDeviceNumber]).toEqual([1, 127]);
    // The largest group, every member at the device limit, still fits one send.
    expect(MESSAGING_LIMITS.maxConversationMembers * MESSAGING_LIMITS.maxActiveDevicesPerMember).toBeLessThanOrEqual(
      MESSAGING_LIMITS.maxEnvelopesPerSend,
    );
  });

  it("fixes the socket's subprotocols, frame version, close codes and keepalive text", () => {
    expect(MAILBOX_SUBPROTOCOL).toBe("up.v1");
    expect(MAILBOX_TICKET_SUBPROTOCOL_PREFIX).toBe("up.ticket.");
    expect(MAILBOX_FRAME_VERSION).toBe(1);
    expect(MAILBOX_CLOSE_CODES).toEqual({ REPLACED: 4001, REVOKED: 4002 });
    // Application close codes: the range RFC 6455 leaves to applications.
    for (const code of Object.values(MAILBOX_CLOSE_CODES)) {
      expect(code).toBeGreaterThanOrEqual(4000);
      expect(code).toBeLessThan(5000);
    }
    // The runtime answers a ping only when it is exactly this text; both are valid frames.
    const ping: MailboxClientFrame = JSON.parse(MAILBOX_PING_FRAME) as MailboxClientFrame;
    const pong: MailboxServerFrame = JSON.parse(MAILBOX_PONG_FRAME) as MailboxServerFrame;
    expect(ping).toEqual({ v: 1, type: "ping" });
    expect(pong).toEqual({ v: 1, type: "pong" });
    // A ticket rides in a subprotocol, so it must be an HTTP token: base64url is.
    expect(`${MAILBOX_TICKET_SUBPROTOCOL_PREFIX}${"A_-z09".repeat(7)}`).toMatch(/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/);
  });

  it("types a send and the frames (compile-time shape)", () => {
    const send: SendMessageRequest = {
      senderDeviceId: "dev_1",
      envelopes: [{ deviceId: "dev_2", type: 3, ciphertext: "b3BhcXVl" }],
    };
    expect(send.ephemeral).toBeUndefined();
    const frames: MailboxServerFrame[] = [
      { v: 1, type: "hello", deviceId: "dev_2", pending: 1 },
      {
        v: 1,
        type: "envelope",
        envelope: {
          id: "env_1",
          conversationId: "cnv_1",
          senderUserId: "usr_1",
          senderDeviceId: "dev_1",
          senderDeviceNumber: 1,
          type: 3,
          ciphertext: "b3BhcXVl",
          receivedAt: "2026-12-10T00:00:00.000Z",
        },
      },
      {
        v: 1,
        type: "ephemeral",
        envelope: {
          conversationId: "cnv_1",
          senderUserId: "usr_1",
          senderDeviceId: "dev_1",
          senderDeviceNumber: 1,
          type: 9,
          ciphertext: "dHlwaW5n",
          sentAt: "2026-12-10T00:00:00.000Z",
        },
      },
    ];
    // An ephemeral envelope has no id: there is nothing to ack.
    expect(Object.keys(frames[2]!.type === "ephemeral" ? frames[2]!.envelope : {})).not.toContain("id");
    const ack: MailboxClientFrame = { v: 1, type: "ack", ids: ["env_1"] };
    expect(ack.ids).toHaveLength(1);
  });

  it("lists the policy action every messaging route asks for", () => {
    expect(ORGANIZATION_ACTIONS).toContain("organization.messaging.use");
  });

  it("types a registration and a bundle (compile-time shape)", () => {
    const request: RegisterDeviceRequest = {
      registrationId: 1,
      identityKey: "BQ==",
      name: "Chrome on Mac",
      signedPreKey: { keyId: 1, publicKey: "BQ==", signature: "AA==" },
      kyberLastResortPreKey: { keyId: 1, publicKey: "CA==", signature: "AA==" },
      oneTimePreKeys: [],
      kyberOneTimePreKeys: [],
    };
    const bundle: PreKeyBundle = {
      deviceId: "dev_1",
      deviceNumber: 1,
      registrationId: request.registrationId,
      identityKey: request.identityKey,
      signedPreKey: request.signedPreKey,
      kyberPreKey: { ...request.kyberLastResortPreKey, lastResort: true },
    };
    // The EC one-time key is optional: a drained device still has a bundle.
    expect(bundle.oneTimePreKey).toBeUndefined();
    expect(bundle.kyberPreKey.lastResort).toBe(true);
  });
});
