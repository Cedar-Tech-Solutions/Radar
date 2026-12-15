"use client";
import { useEffect, useRef, useState } from "react";
import { Share2 } from "lucide-react";

// The city guide's Share button. A guide is the page every campaign and bio link points at, and a
// reader passing one to a friend is the cheapest marketing Radar gets, so it is one tap: the phone's
// own share sheet where there is one, the link copied where there is not.
//
// The address shared is the page's canonical one, not location.href: a reader who arrived on a
// creator's or a campaign's tagged link would otherwise pass that tag on, and credit the creator
// for a visit they did not bring. The preview it unfurls into is the guide's own card
// (scripts/city-og.mjs).
//
// English only, like the guides themselves.

type Status = "idle" | "copied" | "failed";

const MESSAGE: Record<Exclude<Status, "idle">, string> = {
  copied: "Link copied",
  failed: "Couldn't copy the link",
};

export default function ShareGuide({ title, path }: { title: string; path: string }) {
  const [status, setStatus] = useState<Status>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  function show(next: Status) {
    setStatus(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setStatus("idle"), 4000);
  }

  async function share() {
    const url = new URL(path, location.origin).toString();
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title: `${title} — Radar`, url });
        return;
      } catch (cause) {
        // Closing the share sheet is the reader changing their mind, not a failure.
        if (cause instanceof Error && cause.name === "AbortError") return;
        // Any other refusal (no user activation, a blocked target) falls through to copying.
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      show("copied");
    } catch {
      show("failed");
    }
  }

  return (
    <>
      <button type="button" className="city-cta-secondary city-share" onClick={share}>
        <Share2 aria-hidden="true" size={16} />
        Share this guide
      </button>
      <span className="city-share-status" role="status" aria-live="polite">
        {status === "idle" ? "" : MESSAGE[status]}
      </span>
    </>
  );
}
