/** A received action payload, sent to the action that owns its kind (up-actions). */
import type { ActionHost, ActionOutcome, ReceivedAction } from "./host";
import { receiveDelete } from "./delete";
import { receiveEdit } from "./edit";
import { receivePollVote } from "./polls";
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
  }
}
