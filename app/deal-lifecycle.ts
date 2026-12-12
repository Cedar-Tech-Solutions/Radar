export const EXPIRY_GRACE_PERIOD_DAYS = 2;

export const publicDealPredicate =
  "d.active=1 AND d.status='live' AND d.deleted_at IS NULL AND (d.publish_at IS NULL OR datetime(d.publish_at)<=datetime('now'))";

/**
 * A public deal that has not passed its own end date, for a list of what a reader can go and get.
 *
 * An offer stays 'live' for a few days after expires_at, until the expiry cron retires it, so that
 * its own page can say it ended. No list should carry it in the meantime: not the search results
 * (pastItsEnd in app/api/deals/route.ts) and not a city guide.
 */
export const currentDealPredicate = `${publicDealPredicate} AND (d.expires_at IS NULL OR datetime(d.expires_at)>datetime('now'))`;

/**
 * What a deal's own page is, as a SQL expression over `deals d`:
 *
 *   'public'  - the deal is public (publicDealPredicate). An ordinary page.
 *   'retired' - it was public and has ended or been pulled: archived, expired, or paused. The page
 *               stays, with its "no longer available" banner, so links already saved and shared
 *               keep working - but it is noindex and out of the sitemap.
 *   'hidden'  - anything else: a draft, a deal scheduled for later, a soft-deleted row. There is no
 *               page. It answers 404, the same answer /api/deals/[slug] gives, so the page cannot
 *               be used to find out which drafts exist any more than the API can.
 *
 * Built on publicDealPredicate rather than restating it, so the two cannot disagree about what is
 * public.
 */
export const dealPageVisibility =
  `CASE WHEN ${publicDealPredicate} THEN 'public' WHEN d.deleted_at IS NULL AND d.status IN ('archived','expired','paused') THEN 'retired' ELSE 'hidden' END`;

/**
 * Whether a deal was public and has since been deleted, as a SQL expression over `deals d` (1 or 0).
 * A soft delete keeps the status the deal had, so a deleted row whose status is one a public or
 * retired page had (live, archived, expired, paused) was once a page search engines may have
 * indexed; its address redirects to the city guide rather than answering 404 (the deal page).
 * A deleted draft or scheduled deal never had a page, and stays exactly as hidden as it was.
 */
export const dealRemovedAfterPublic =
  "CASE WHEN d.deleted_at IS NOT NULL AND d.status IN ('live','archived','expired','paused') THEN 1 ELSE 0 END";

export const expireDealsStatement =
  `UPDATE deals SET status='expired',active=0,updated_at=CURRENT_TIMESTAMP WHERE status='live' AND expires_at IS NOT NULL AND datetime(expires_at)<=datetime('now','-${EXPIRY_GRACE_PERIOD_DAYS} days')`;
