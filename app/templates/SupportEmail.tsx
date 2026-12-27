import type { ReactNode } from "react";
import { SUPPORT_EMAIL } from "../business-contact";

/**
 * The link to Radar's support address, the one way every page writes it.
 *
 * With no children it shows the address itself; with children it is those words linked to the
 * address ("Contact us"). `subject` starts the reader's message with a subject line, written
 * plainly here and encoded for the link. The address comes from app/business-contact.ts and from nowhere else:
 * tests/site-templates.test.mjs fails a page that spells it out.
 */
export default function SupportEmail({ children, className, subject }: { children?: ReactNode; className?: string; subject?: string }) {
  return <a className={className} href={`mailto:${SUPPORT_EMAIL}${subject ? `?subject=${encodeURIComponent(subject)}` : ""}`}>{children ?? SUPPORT_EMAIL}</a>;
}
