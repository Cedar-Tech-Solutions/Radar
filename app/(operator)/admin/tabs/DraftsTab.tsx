"use client";
import DraftReview from "../DraftReview";
import { DRAFT_REVIEW_LIMIT, type DraftReviewRow } from "../../../draft-review";
import { useWorkspace } from "../workspace";

/** How many decisions the list may run short by before it is read again to fill it up. */
const TOP_UP_AFTER = 50;

export default function DraftsTab() {
  const {
    data, now, load, refreshDeal, findDeal, openEditor, setNotice, canCreateDeals, canPublishDeals, canVerifyDeals,
  } = useWorkspace();
  // The editor opens over this tab rather than switching to the inventory, so the reviewer's place
  // in the draft list is still there when they close it. The list holds what a reviewer reads, so
  // the rest of the deal is read as it is opened.
  async function editDraft(draft: DraftReviewRow) {
    try {
      const found = await findDeal(draft.id);
      if (found) return openEditor(found);
      setNotice(`${draft.restaurant} (${draft.title}) could not be found to edit. It may have just been removed.`);
    } catch {
      setNotice("The draft could not be loaded for editing. Please try again.");
    }
  }
  // A decision takes its draft off the list, and nothing else is read. The list starts at the first
  // 300 of the backlog, so it is read again once it has run short and more are waiting behind it.
  async function afterDecision(id: string): Promise<DraftReviewRow[] | null> {
    const fresh = await refreshDeal(id);
    if (!fresh) return null;
    const drafts = fresh.draftReview || [];
    const runShort = drafts.length <= DRAFT_REVIEW_LIMIT - TOP_UP_AFTER && fresh.badges.drafts > drafts.length;
    return (runShort && (await load())?.draftReview) || drafts;
  }
  return (
    <DraftReview
      drafts={data.draftReview || []}
      waiting={data.badges.drafts}
      now={now}
      canPublish={canPublishDeals}
      canVerify={canVerifyDeals}
      canEdit={canCreateDeals}
      onEdit={editDraft}
      onChanged={afterDecision}
    />
  );
}
