import { env } from "cloudflare:workers";
import { cancelSubscription } from "./stripe";
import type { AppUser } from "./auth";
import { DELETION_GRACE_DAYS, PENDING_DELETION_STATUS, identityCall } from "./account-purge";
import { buildDeletionScheduledEmail } from "./account-emails";
import { emailLocale } from "./billing-emails";
import { sendEmail } from "./email";

// Deleting an account: the request, which is this file, and the erasure two weeks later, which is
// app/account-purge.ts (where the lists of what is erased live).
//
// App Review guideline 5.1.1(v): "If your app supports account creation, you must also offer
// account deletion within the app." Radar creates accounts, so this is not optional, and a link
// to a website does not satisfy it — the deletion has to start and finish inside the app. Apple
// accepts a deletion that takes a reasonable time as long as the person is told how long; the
// dashboard, the app's screen and the email sent from here all say fourteen days.
//
// The request closes the account at once. Three systems hold a piece of it:
//
//   1. Stripe, because an account can be deleted while a subscription is still billing. Canceling
//      is first, and a failure here stops the whole thing: an account nobody can sign in to, with
//      a charge still recurring against it, is the worst outcome a "delete" button can have.
//   2. Clerk, which owns the credential. The sign-in is banned, which also ends every session, so
//      nobody - the person, or whoever had their session - can get back in during the two weeks.
//      It is deleted outright when the rows are.
//   3. D1, which holds everything else. The row is marked `pending_deletion`, which every reader
//      of an account already treats as "not an account": app/auth.ts signs it out, and the digest
//      and billing jobs only write to `status='active'`.
//
// The order matters and is the reverse of convenience: the things that can fail and that cost
// money go first, while the account still exists to retry against.
//
// Nothing here is a way to read the data during the two weeks. It waits, so that a deletion that
// was a mistake or was not the person's own can be undone by support (app/account-restore.ts),
// and then it is gone.

export { ANONYMISED_TABLES, DELETION_GRACE_DAYS, PERSONAL_TABLES } from "./account-purge";

export type DeletionFailure = { code: string; message: string };
export type DeletionRequest = { failure: DeletionFailure; purgeAt?: undefined } | { failure?: undefined; purgeAt: Date };

/** Absent only where there is no identity provider at all (local runs, tests). */
export const identitySecret = () => (env as unknown as Record<string, string | undefined>).CLERK_SECRET_KEY || null;

/** Every Clerk sign-in attached to the account. Usually one; an address matched twice makes two. */
export async function identitySubjects(userId: string, known?: string | null): Promise<string[]> {
  const rows = await env.DB.prepare("SELECT subject FROM auth_identities WHERE user_id=? AND provider='clerk'").bind(userId).all<{ subject: string }>();
  return [...new Set([...(known ? [known] : []), ...(rows.results ?? []).map((row) => row.subject)])];
}

/**
 * Closes the account and schedules its rows for erasure in DELETION_GRACE_DAYS.
 *
 * Returns a failure rather than throwing, because every caller has to tell the person something
 * specific: "your subscription could not be canceled, so nothing was deleted" is actionable and
 * "something went wrong" is not.
 */
export async function requestAccountDeletion(user: AppUser): Promise<DeletionRequest> {
  // 1. Money first, while there is still an account to come back to.
  const account = await env.DB.prepare("SELECT stripe_subscription_id,name,language,timezone FROM users WHERE id=?")
    .bind(user.userId)
    .first<{ stripe_subscription_id: string | null; name: string | null; language: string | null; timezone: string | null }>();
  if (account?.stripe_subscription_id) {
    try {
      await cancelSubscription(account.stripe_subscription_id);
    } catch {
      return { failure: {
        code: "SUBSCRIPTION_CANCEL_FAILED",
        message: "Your subscription could not be canceled, so nothing was deleted. Try again in a moment.",
      } };
    }
  }

  // 2. The credential. Done before the row so that a failure leaves an account that still works,
  // rather than a sign-in that succeeds into nothing.
  const secret = identitySecret();
  const subjects = secret ? await identitySubjects(user.userId, user.clerkUserId) : [];
  for (const subject of subjects) {
    if (await identityCall(secret!, subject, "ban")) continue;
    // Any sign-in blocked before this one failed is opened again: nothing was deleted.
    for (const blocked of subjects.slice(0, subjects.indexOf(subject))) await identityCall(secret!, blocked, "unban");
    return { failure: {
      code: "IDENTITY_DELETE_FAILED",
      message: "Your sign-in could not be removed, so nothing was deleted. Try again in a moment.",
    } };
  }

  // 3. The row. One batch, so a half-closed account is not a state this can end in.
  const requestedAt = new Date();
  try {
    await env.DB.batch([
      env.DB.prepare("UPDATE users SET status=?,deletion_requested_at=? WHERE id=?").bind(PENDING_DELETION_STATUS, requestedAt.toISOString(), user.userId),
      // A creator's public page and tracked link are theirs to take down with the account, now
      // rather than in two weeks. Commissions already earned are untouched.
      env.DB.prepare("UPDATE creator_profiles SET status='paused',updated_at=CURRENT_TIMESTAMP WHERE user_id=? AND status='active'").bind(user.userId),
      env.DB.prepare("INSERT INTO audit_log(actor_id,actor_role,action,target_type,target_id,details) VALUES(?,?,'account_deletion_requested','user',?,?)")
        .bind(user.userId, user.role, user.userId, JSON.stringify({ graceDays: DELETION_GRACE_DAYS })),
    ]);
  } catch {
    // The sign-in was blocked a moment ago and the account is still open: undo the block, so what
    // is left is an account that works and a deletion that can be asked for again.
    for (const subject of subjects) await identityCall(secret!, subject, "unban");
    return { failure: { code: "DELETION_FAILED", message: "Your account could not be deleted. Try again in a moment." } };
  }

  // The date in writing, and the one warning a person who did not ask for this will get. A mail
  // that cannot be sent does not undo a deletion that has been asked for.
  const purgeAt = new Date(requestedAt.getTime() + DELETION_GRACE_DAYS * 86_400_000);
  try {
    const mail = buildDeletionScheduledEmail({ locale: emailLocale(account?.language), recipientName: account?.name || null, timezone: account?.timezone || null, purgeAt, graceDays: DELETION_GRACE_DAYS });
    await sendEmail({ to: user.email, subject: mail.subject, html: mail.html, text: mail.text, tag: "account-deletion", audience: "transactional" });
  } catch { /* delivery is switched off, or the provider refused; the screen has said the same thing */ }

  return { purgeAt };
}
