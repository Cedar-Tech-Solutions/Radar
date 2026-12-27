import type { ReactNode } from "react";
import SupportEmail from "./SupportEmail";

/**
 * English, for the operator area, which has no message catalogue to read. The same sentence as
 * `siteFooter.changeNotice` in messages/en.json; tests/site-templates.test.mjs holds the two
 * together.
 */
export const CHANGE_NOTICE_EN = {
  before: "Radar is still growing. Features can change, and some are still being discussed by our developers. Questions? Email ",
  after: " and we would be happy to help.",
} as const;

/**
 * The standing note that Radar changes: features are not final, some are still under discussion,
 * and the support address answers questions about any of it.
 *
 * It is one sentence, shown the same way at the foot of every public page (SiteFooter) and every
 * workspace (WorkspaceFooter). It promises nothing and takes nothing back: how a reader is told
 * about a change that matters to them, and what they can do about it, stays in section 17 of the
 * Terms.
 *
 * `before` and `after` are the words on either side of the address. The translated pages pass
 * their own (LocalizedChangeNotice); the operator area takes the English default.
 */
export default function ChangeNotice({ before = CHANGE_NOTICE_EN.before, after = CHANGE_NOTICE_EN.after }: { before?: ReactNode; after?: ReactNode }) {
  return <p className="change-notice">{before}<SupportEmail />{after}</p>;
}
