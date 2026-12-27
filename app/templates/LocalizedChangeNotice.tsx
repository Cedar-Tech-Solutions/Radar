"use client";
import { useTranslations } from "next-intl";
import SupportEmail from "./SupportEmail";

/**
 * ChangeNotice in the reader's language, for pages under app/[locale].
 *
 * It reads `siteFooter.changeNotice`, a namespace every such page already sends to the browser
 * (SHARED_CLIENT_NAMESPACES in i18n/client-messages.ts), so no page has to provide anything for it.
 */
export default function LocalizedChangeNotice() {
  const t = useTranslations("siteFooter");
  return <p className="change-notice">{t.rich("changeNotice", { email: () => <SupportEmail /> })}</p>;
}
