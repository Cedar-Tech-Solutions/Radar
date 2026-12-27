import { env } from "cloudflare:workers";
import { PENDING_DELETION_STATUS, identityCall } from "./account-purge";
import { identitySecret, identitySubjects } from "./account-deletion";

// Undoing "Delete account" during its 14 days. Staff only (restore_account in /api/admin), on a
// written request from the address on the account: the person cannot do it themselves, because
// their sign-in is blocked from the moment they ask.
//
// Apart from app/account-deletion.ts so that nothing a reader's own request can reach imports it.

export type RestoreFailure = { code: string; message: string };

/**
 * Reopens an account that is waiting out its grace period.
 *
 * What comes back is the account and its rows. A subscription canceled by the deletion stays
 * canceled, and a creator profile stays paused until staff reactivate it: both were ended on
 * purpose and neither should restart without someone deciding it.
 */
export async function restoreAccount(userId: string): Promise<RestoreFailure | null> {
  const account = await env.DB.prepare("SELECT status FROM users WHERE id=?").bind(userId).first<{ status: string }>();
  if (!account) return { code: "USER_NOT_FOUND", message: "That account could not be found. If its 14 days have passed, it has been deleted and cannot be restored." };
  if (account.status !== PENDING_DELETION_STATUS) return { code: "NOT_PENDING_DELETION", message: "That account is not scheduled for deletion." };
  const secret = identitySecret();
  if (secret) {
    for (const subject of await identitySubjects(userId)) {
      if (!(await identityCall(secret, subject, "unban")))
        return { code: "IDENTITY_RESTORE_FAILED", message: "The sign-in could not be reopened, so nothing was changed. Try again in a moment." };
    }
  }
  // The status is in the WHERE as well: the hourly purge may have reached this account between
  // the read above and now, and an UPDATE that matches nothing must not report a restore.
  const restored = await env.DB.prepare("UPDATE users SET status='active',deletion_requested_at=NULL WHERE id=? AND status=?").bind(userId, PENDING_DELETION_STATUS).run();
  if (!restored.meta?.changes) return { code: "USER_NOT_FOUND", message: "That account has already been deleted and cannot be restored." };
  return null;
}
