/** A received action payload, sent to the action that owns its kind (up-actions). */
import type { ActionHost, ActionOutcome, ReceivedAction } from "./host";
import { receiveDelete } from "./delete";
import { receiveEdit } from "./edit";
import { unchanged } from "./host";
import { receivePollVote } from "./polls";
import { receiveResendRequest } from "./resend";
import { receiveStar } from "./star";
import type { ActionPayload } from "./wire";

export function receiveAction(host: ActionHost, payload: ActionPayload, received: ReceivedAction): Promise<ActionOutcome> {
  switch (payload.kind) {
    case "edit":
      return receiveEdit(host, payload, received);
    case "delete":
      return receiveDelete(host, payload, received);
    case "star":
      return receiveStar(host, payload, received);
    case "poll-vote":
      return receivePollVote(host, payload, received);
    case "resend-request":
      return receiveResendRequest(host, payload, received);
    case "resend-skip":
      return Promise.resolve(unchanged(received));
  }
}
