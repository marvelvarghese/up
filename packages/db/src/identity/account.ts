// Account deletion, identity side (up-launch LN-4): the account itself goes
// last, in one atomic batch. Everything identity-worker holds about a person:
//
//   identity_login_challenges  sign-in codes (hashed)
//   identity_phone_challenges  texted codes (hashed): the ones asked for by
//                              the account, and every one sent to a number
//                              on the account
//   identity_sessions          every session, so every device is signed out
//   identity_auth_identities   the email / OAuth identities
//   identity_security_events   their sign-in history
//   identity_profile_photos    the profile photo (also ON DELETE CASCADE)
//   identity_users             the account: email, name, about
//   notifications_notifications  mail sent to their address (sign-in
//                              codes, invitations), and its delivery attempts
//
// Idempotent: deleting an account that is already gone deletes nothing.

import { executeBatch, type SqlExecutor } from "../d1/executor.js";

export interface IdentityPurgeCounts {
  account: number;
  mail: number;
  sessions: number;
  signInHistory: number;
}

export function createIdentityAccountRepository(executor: SqlExecutor) {
  return {
    async deleteAccount(userId: string): Promise<IdentityPurgeCounts> {
      const toThem = `notification_id IN (SELECT id FROM notifications_notifications
                        WHERE lower(recipient_address) = (SELECT email_lower FROM identity_users WHERE id = $1))`;
      const results = await executeBatch(executor, [
        { text: `DELETE FROM notifications_notification_attempts WHERE ${toThem} RETURNING 1`, params: [userId] },
        {
          text: `DELETE FROM notifications_notifications
                 WHERE lower(recipient_address) = (SELECT email_lower FROM identity_users WHERE id = $1) RETURNING 1`,
          params: [userId],
        },
        { text: "DELETE FROM identity_login_challenges WHERE user_id = $1 RETURNING 1", params: [userId] },
        // Before the identities go: they say which numbers are the account's.
        {
          text: `DELETE FROM identity_phone_challenges
                 WHERE user_id = $1
                    OR phone_e164 IN (SELECT subject FROM identity_auth_identities WHERE user_id = $1 AND provider = 'phone')
                 RETURNING 1`,
          params: [userId],
        },
        { text: "DELETE FROM identity_sessions WHERE user_id = $1 RETURNING 1", params: [userId] },
        { text: "DELETE FROM identity_auth_identities WHERE user_id = $1 RETURNING 1", params: [userId] },
        { text: "DELETE FROM identity_security_events WHERE user_id = $1 RETURNING 1", params: [userId] },
        { text: "DELETE FROM identity_profile_photos WHERE user_id = $1 RETURNING 1", params: [userId] },
        { text: "DELETE FROM identity_users WHERE id = $1 RETURNING 1", params: [userId] },
      ]);
      return { mail: results[1]!.rowCount, sessions: results[4]!.rowCount, signInHistory: results[6]!.rowCount, account: results[8]!.rowCount };
    },
  };
}
