import type { AdminTab } from "./sections";
import type { AdminChangedDeal, AdminData, AdminDeal, AdminDealName } from "./types";

// WHAT EACH SECTION OF THE STAFF WORKSPACE READS.
//
// The workspace is one page with twenty sections, and it used to read all of them every time: on
// opening it, on every link in the sidebar (each is a route of its own, so the page starts over),
// and again after every action. D1 counts every row a query reads and stops answering for the day at
// five million on the free plan, for the public site as well as for staff, and an afternoon of
// checking deals was enough to get there (docs/D1-BUDGET.md).
//
// So a load names what the section on screen shows, and reads that. An action on one deal does not
// read a list again at all: the answer carries that deal as it is now, and it is laid over the lists
// that hold it (holdChangedDeal).
//
// Read by the browser to ask and by GET /api/admin to answer, so the two cannot drift. This decides
// what a section needs, never who may see it: the route checks each part's own permission whatever
// it was asked for (docs/ROLES.md).

/** Everything GET /api/admin can be asked for, by its name in AdminData. */
export const WORKSPACE_DATA = [
  "deals", "dealNames", "dealTotals", "drinkRuleAlerts", "draftReview", "reviewQueue", "restaurants", "staffReminders",
  "coverage", "coverageTree", "trends", "growth", "metrics", "settings", "approvals", "staffDirectory",
  "suggestions", "reports", "feedback", "users", "waitlist", "consents", "suppressions", "sponsorships",
  "restaurantManagers", "dealChangeRequests", "campaignVisits", "rolePermissions", "userPermissions",
  "creatorProfiles", "creatorApplications", "creatorCommissions", "creatorPayouts", "affiliateBalances", "creatorRoster",
] as const satisfies readonly (keyof AdminData)[];
export type WorkspaceData = (typeof WORKSPACE_DATA)[number];

const TAB_DATA: Record<AdminTab, readonly WorkspaceData[]> = {
  overview: ["dealTotals", "drinkRuleAlerts", "staffReminders", "reviewQueue", "trends"],
  drafts: ["draftReview"],
  deals: ["deals", "dealTotals"],
  ended: ["deals"],
  restaurants: ["restaurants", "restaurantManagers", "dealChangeRequests"],
  coverage: ["coverage", "coverageTree"],
  suggestions: ["suggestions", "dealNames"],
  reports: ["reports"],
  feedback: ["feedback"],
  mail: ["users", "waitlist"],
  campaigns: ["campaignVisits", "staffDirectory"],
  // Reads the public deals API itself.
  social: [],
  growth: ["growth"],
  affiliates: ["creatorApplications", "creatorCommissions", "creatorPayouts", "affiliateBalances", "creatorRoster", "approvals"],
  sponsorships: ["sponsorships", "dealNames", "coverage", "approvals"],
  users: ["users", "restaurants", "restaurantManagers", "creatorProfiles", "rolePermissions", "userPermissions"],
  directory: ["staffDirectory", "rolePermissions"],
  // Pages through its own route (GET /api/admin/audit).
  audit: [],
  admin: ["approvals", "metrics", "growth", "settings", "rolePermissions"],
  developer: ["dealNames"],
  help: [],
};

/** What the section on screen shows. */
export function dataForTab(tab: string): readonly WorkspaceData[] {
  return TAB_DATA[tab as AdminTab] ?? [];
}

/** The records the workspace search finds, read once somebody opens it. */
export const SEARCH_DATA: readonly WorkspaceData[] = ["dealNames", "restaurants", "staffDirectory"];

// Brought up to date from the one deal an action changed.
const MERGED: ReadonlySet<WorkspaceData> = new Set(["deals", "dealNames", "draftReview", "dealTotals"]);
// Counts over months, or over the whole catalogue, that nobody watches move by one.
const UNMOVED: ReadonlySet<WorkspaceData> = new Set(["trends", "growth", "coverage", "coverageTree"]);

/**
 * What the section on screen has to read again after an action on one deal. `recount` when the status
 * strip has to be counted again: the deal's status moved, and the page never knew what from.
 */
export function dataAfterDealAction(tab: string, recount = false): readonly WorkspaceData[] {
  return dataForTab(tab).filter((name) => (recount && name === "dealTotals") || (!MERGED.has(name) && !UNMOVED.has(name)));
}

// What an action that is not about a deal changed, for the ones that change less than their section
// shows. A finished reminder leaves the overview's list, and takes its note off the draft it was for.
const CHANGED_BY: Readonly<Record<string, readonly WorkspaceData[] | undefined>> = { resolve_staff_reminder: ["staffReminders", "draftReview"] };

/** What the section on screen has to read again after an action that is not about a deal: all of it, where nothing says less. */
export function dataAfterAction(tab: string, action: string): readonly WorkspaceData[] {
  const changed = CHANGED_BY[action];
  return changed ? dataForTab(tab).filter((name) => changed.includes(name)) : dataForTab(tab);
}

/** What else, of what is held, is still up to date after it. */
export function dataUntouchedBy(action: string, fresh: Iterable<WorkspaceData>): WorkspaceData[] {
  const changed = CHANGED_BY[action];
  return changed ? [...fresh].filter((name) => !changed.includes(name)) : [];
}

/** What a load was asked for: the names in `?parts=`, or null for all of it. */
export function parseWorkspaceData(parts: string | null): ReadonlySet<WorkspaceData> | null {
  if (parts === null) return null;
  const named = new Set(parts.split(","));
  return new Set(WORKSPACE_DATA.filter((name) => named.has(name)));
}

// ── What the page holds ──────────────────────────────────────────────────────────────────────

/** An answer from GET /api/admin: who is asking, the sidebar's counts, and whatever was asked for. */
export type WorkspaceAnswer = Pick<AdminData, "currentUser" | "badges"> & Partial<AdminData> & { changed?: AdminChangedDeal };

/** Everything read so far, and the names of what in it is up to date. */
export interface HeldData { data: AdminData; fresh: ReadonlySet<WorkspaceData> }

const NOTHING: Pick<AdminData, "deals" | "dealNames" | "suggestions" | "users" | "feedback" | "restaurants"> = {
  deals: [], dealNames: [], suggestions: [], users: [], feedback: [], restaurants: [],
};

/** Lays an answer over what is held. `fresh` is what is up to date once it is. */
export function holdAnswer(held: HeldData | null, answer: WorkspaceAnswer, fresh: Iterable<WorkspaceData>): HeldData {
  return { data: { ...NOTHING, ...held?.data, ...answer }, fresh: new Set(fresh) };
}

/**
 * The rows with a changed deal, and the other deals of its restaurant, as they are now: replaced
 * where they are listed, dropped where the deal is gone. `add` puts a deal the rows do not hold
 * first, where whoever just made it will see it.
 */
export function withChangedDeal<T extends { id: string }>(rows: T[], { id, deals }: AdminChangedDeal, toRow: (deal: AdminDeal) => T, add = false): T[] {
  const now = new Map(deals.map((deal) => [deal.id, toRow(deal)]));
  const laid = rows.flatMap((row) => now.get(row.id) ?? (row.id === id ? [] : [row]));
  const deal = now.get(id);
  return add && deal && !rows.some((row) => row.id === id) ? [deal, ...laid] : laid;
}

const dealName = ({ id, restaurant, title, city, cuisine, status, location_region, location_country }: AdminDeal): AdminDealName =>
  ({ id, restaurant, title, city, cuisine, status, location_region, location_country });

/** The status the page has a deal in: null for one that is new, undefined when no list it holds has it. */
export function heldStatus({ data, fresh }: HeldData, id: string | undefined): string | null | undefined {
  if (id === undefined) return null;
  for (const name of ["deals", "dealNames"] as const) {
    const row = fresh.has(name) ? data[name].find((deal) => deal.id === id) : undefined;
    if (row) return row.status;
  }
  return fresh.has("draftReview") && data.draftReview?.some((draft) => draft.id === id) ? "draft" : undefined;
}

/**
 * Lays the answer to an action on one deal over what is held: the lists that hold the deal take its
 * new row, and the status strip moves by one, from `before` (heldStatus, ahead of the action) to what
 * the deal is now. Only lists that are up to date are touched: any other is read whole before it is
 * shown.
 */
export function holdChangedDeal({ data, fresh }: HeldData, answer: WorkspaceAnswer, changed: AdminChangedDeal, tab: string, before: string | null | undefined): HeldData {
  const merged: Partial<AdminData> = {};
  if (fresh.has("deals")) merged.deals = withChangedDeal(data.deals, changed, (deal) => deal, true);
  if (fresh.has("dealNames")) merged.dealNames = withChangedDeal(data.dealNames, changed, dealName, true);
  if (fresh.has("draftReview") && data.draftReview) {
    const { draft } = changed;
    merged.draftReview = draft && !data.draftReview.some((row) => row.id === draft.id)
      ? [draft, ...data.draftReview]
      : data.draftReview.flatMap((row) => (row.id !== changed.id ? [row] : draft ? [draft] : []));
  }
  if (fresh.has("dealTotals") && data.dealTotals && before !== undefined) {
    merged.dealTotals = shiftDealTotals(data.dealTotals, before, changed.deals.find((deal) => deal.id === changed.id)?.status ?? null);
  }
  const shown = new Set(dataForTab(tab));
  return holdAnswer(
    { data: { ...data, ...merged }, fresh }, answer,
    WORKSPACE_DATA.filter((name) => name in answer || (fresh.has(name) && (MERGED.has(name) || shown.has(name)))),
  );
}

type DealTotals = NonNullable<AdminData["dealTotals"]>;
const LIFECYCLE = ["live", "draft", "scheduled", "paused", "expired", "archived"] as const;

/** The status strip after one deal went from `before` to `after`. Null is a deal that was, or is, not there. */
export function shiftDealTotals(totals: DealTotals, before: string | null, after: string | null): DealTotals {
  const next = { ...totals };
  for (const [status, by] of [[before, -1], [after, 1]] as const) {
    if (status === null) continue;
    next.total += by;
    const counted = LIFECYCLE.find((name) => name === status);
    if (counted) next[counted] = Math.max(0, next[counted] + by);
  }
  return next;
}
