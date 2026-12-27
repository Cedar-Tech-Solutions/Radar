// The second half of deleting an account: erasing its rows, two weeks after the person asked.
//
// app/account-deletion.ts is the first half. It closes the account the moment "Delete account" is
// confirmed - the subscription is canceled, the sign-in is blocked, nothing is mailed or pushed -
// and writes users.deletion_requested_at. From then on the rows only wait. They are kept for
// DELETION_GRACE_DAYS so that a deletion somebody did not mean (a stolen session, the wrong
// account, a change of mind) can be put right by writing to support, and for no other use.
//
// This half runs from the Worker's hourly cron, so it is import-free like app/retention.ts: the
// Worker entry pulls in nothing but this file, and the sign-in is removed with a plain fetch
// rather than through the Clerk SDK (identityCall).
//
// The periods and the table lists are Radar's published retention schedule (the Privacy Policy
// states them, and docs/PRIVACY-PROGRAM.md); change them together.

/** Days between the deletion request and the rows being erased. Published; see above. */
export const DELETION_GRACE_DAYS = 14;

/** users.status while the account waits out the grace period. Anything but 'active' is signed out (app/auth.ts). */
export const PENDING_DELETION_STATUS = "pending_deletion";

/**
 * Every table with a row belonging to a person, and the column that says so.
 *
 * Listed explicitly rather than discovered, because "delete the user's data" is a promise and a
 * loop over whatever tables happen to exist is not a promise, it is a guess. A new table holding
 * personal data has to be added here — tests/account-deletion.test.mjs fails when one is not.
 */
export const PERSONAL_TABLES = [
  "apple_subscriptions",
  "auth_identities",
  "creator_applications",
  "creator_profiles",
  "device_tokens",
  "plan_grants",
  "email_consents",
  "email_deliveries",
  "excluded_restaurants",
  "favorites",
  "feedback",
  "notification_preferences",
  "product_events",
  "reports",
  "restaurant_managers",
  "saved_locations",
  "saved_restaurants",
  "user_permissions",
] as const;

/**
 * Tables where the person's row is someone else's record, so deletion clears the link instead of
 * removing the row.
 *
 * `creator_commissions` is money. A row says a creator earned a share of an invoice; its `user_id`
 * is the subscriber who paid it. Deleting the subscriber's account must not delete what a third
 * party is owed, and must not quietly reduce a payout that has already been reported to them — so
 * the row stays and the column that points at a person goes. What is left is an amount, a currency
 * and a date, which is what an accounting record needs and is no longer personal data.
 *
 * `cancellation_reasons` and `save_offers` are the other kind: aggregates the product is steered by.
 * Someone who leaves because a city had nothing for them has said something about the catalog, and
 * whether they took the pause they were offered says something about the offer. Both stay true after
 * the account is gone. Deleting the rows would quietly revise the history the Growth tab reads -
 * making a reason look less common than it was, and a save rate look better or worse than it was.
 * Detached from the person, a reason code, an offer key, an accepted flag and a date are not
 * personal data.
 *
 * `suggestions` is the catalog's provenance: a submitted offer may already be a live deal, and the
 * review trail behind it has to outlast the person who sent it. It also holds the contact address
 * the form asked for, so deletion clears that alongside the link (the column is NOT NULL, so it is
 * emptied rather than nulled).
 */
export const ANONYMISED_TABLES = [
  "cancellation_reasons",
  "creator_commissions",
  "save_offers",
  "suggestions",
] as const;

/** The little of D1 this needs, so the Worker entry and the Node tests can both hand one in. */
type PurgeStatement = {
  bind(...values: unknown[]): PurgeStatement;
  all<T>(): Promise<{ results?: T[] }>;
  run(): Promise<unknown>;
};
export type PurgeDatabase = {
  prepare(sql: string): PurgeStatement;
  batch(statements: PurgeStatement[]): Promise<unknown>;
};

/** Accounts erased per hourly tick. Each costs one identity call and one batch; the rest wait an hour. */
export const PURGE_BATCH = 5;

/** The accounts whose grace period has run out, oldest request first. */
export const DUE_ACCOUNTS_SQL = `SELECT id FROM users
  WHERE status='${PENDING_DELETION_STATUS}' AND deletion_requested_at IS NOT NULL
    AND datetime(deletion_requested_at) <= datetime('now','-${DELETION_GRACE_DAYS} days')
  ORDER BY deletion_requested_at LIMIT ?`;

/**
 * One call to the identity provider (Clerk's Backend API) about one sign-in: "ban" blocks it and
 * ends its sessions, "unban" lifts that, "delete" removes it. A plain fetch rather than the SDK,
 * so this file stays import-free for the Worker entry.
 *
 * True when it took effect - including when the provider had already lost the user, which is not
 * a reason to strand the person's rows here or to refuse their request.
 */
export async function identityCall(secret: string, subject: string, call: "ban" | "unban" | "delete"): Promise<boolean> {
  try {
    const user = `https://api.clerk.com/v1/users/${encodeURIComponent(subject)}`;
    const response = await fetch(call === "delete" ? user : `${user}/${call}`, {
      method: call === "delete" ? "DELETE" : "POST",
      headers: { authorization: `Bearer ${secret}` },
    });
    return response.ok || response.status === 404;
  } catch {
    return false;
  }
}

/** Every row of one account, in one batch, so a half-deleted account is not a state this can end in. */
export async function purgeAccountRows(db: PurgeDatabase, userId: string): Promise<void> {
  await db.batch([
    // Rows keyed by something other than user_id, so the table lists above cannot reach them. Both
    // go first, while the deliveries and addresses that find them still exist.
    // The provider's raw events for this person's deliveries; their payload carries the address.
    db.prepare("DELETE FROM email_events WHERE delivery_id IN (SELECT id FROM email_deliveries WHERE user_id=?)").bind(userId),
    // A homepage "keep me posted" signup at an address this account used. It is the same person's
    // address and consent, and leaving it would keep mailing someone who asked to be forgotten.
    // email_suppressions is deliberately not here: it is what keeps an unsubscribed address unsent.
    db.prepare(
      "DELETE FROM email_leads WHERE lower(email) IN (SELECT lower(email) FROM users WHERE id=? UNION SELECT lower(email) FROM email_consents WHERE user_id=?)",
    ).bind(userId, userId),
    ...PERSONAL_TABLES.map((table) => db.prepare(`DELETE FROM ${table} WHERE user_id=?`).bind(userId)),
    // Before the link is cleared below, while the rows can still be found by it.
    db.prepare("UPDATE suggestions SET email='' WHERE user_id=?").bind(userId),
    ...ANONYMISED_TABLES.map((table) => db.prepare(`UPDATE ${table} SET user_id=NULL WHERE user_id=?`).bind(userId)),
    db.prepare("DELETE FROM users WHERE id=?").bind(userId),
  ]);
}

/**
 * Erases the accounts whose grace period has ended: the sign-in first, then the rows.
 *
 * The sign-in goes first for the reason it always did: without it the person can sign back in and
 * Radar politely creates them a fresh empty account. An account whose sign-in could not be removed
 * is left exactly as it was and counted as failed, so the next tick tries again.
 *
 * `identitySecret` is absent only where there is no identity provider at all (local runs, tests);
 * the rows are still erased there.
 */
export async function purgeDueAccounts(
  db: PurgeDatabase,
  identitySecret: string | undefined,
  limit = PURGE_BATCH,
): Promise<{ purged: number; failed: number }> {
  const due = (await db.prepare(DUE_ACCOUNTS_SQL).bind(limit).all<{ id: string }>()).results ?? [];
  let purged = 0, failed = 0;
  for (const { id } of due) {
    try {
      if (identitySecret) {
        const identities = (await db.prepare("SELECT subject FROM auth_identities WHERE user_id=? AND provider='clerk'").bind(id).all<{ subject: string }>()).results ?? [];
        let removed = true;
        for (const { subject } of identities) removed = (await identityCall(identitySecret, subject, "delete")) && removed;
        if (!removed) { failed += 1; continue; }
      }
      await purgeAccountRows(db, id);
      purged += 1;
    } catch {
      failed += 1;
    }
  }
  return { purged, failed };
}
