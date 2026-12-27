import type { ElementType, ReactNode } from "react";
import RadarScan from "../RadarScan";
import ChangeNotice from "./ChangeNotice";

// The parts every signed-in workspace is built from: the personal dashboard, the staff workspace,
// the restaurant portal, the creator workspace and the affiliate portal.
//
// Each of the five wrote its own heading, its own "loading" and "could not load" screens, and its
// own notice bar. They had drifted in small ways a person notices only by using two of them: three
// different names for the same failure, a notice that a screen reader announced in two workspaces
// and not in the other three. These are the one copy of each. No hooks and no translation here, so
// they work in the translated dashboard (which passes its own words) and in the English-only
// operator area (which takes the defaults) alike.

/** The top of a workspace page: label, title, one line of introduction, and who is signed in. */
export function WorkspaceHeader({ kicker, title, intro, aside }: { kicker: ReactNode; title: ReactNode; intro?: ReactNode; aside?: ReactNode }) {
  return (
    <header>
      <div>
        <span className="kicker">{kicker}</span>
        <h1>{title}</h1>
        {intro ? <p>{intro}</p> : null}
      </div>
      {aside}
    </header>
  );
}

type FrameProps = {
  /** "main" where the screen is the whole page's content, with the id the skip link points at. */
  as?: ElementType;
  id?: string;
};

/** The screen a workspace shows while its first load is in flight. */
export function WorkspaceLoading({ label, as: Tag = "div", id }: FrameProps & { label: ReactNode }) {
  return (
    <Tag id={id} tabIndex={id ? -1 : undefined} className="portal-loading">
      <div className="portal-loading-body"><RadarScan /><p>{label}</p></div>
    </Tag>
  );
}

/**
 * The screen a workspace shows when that load failed: what happened, a way to try again, and a way
 * out. `message` is the error as the API worded it for a person (app/api-error-text.ts), never a
 * stack or a status code.
 */
export function WorkspaceError({
  icon, title, message, onRetry, retryLabel = "Try again", exit, as: Tag = "div", id,
}: FrameProps & { icon: ReactNode; title: ReactNode; message: ReactNode; onRetry: () => void; retryLabel?: ReactNode; exit: ReactNode }) {
  return (
    <Tag id={id} tabIndex={id ? -1 : undefined} className="portal-loading portal-error">
      {icon}
      <h1>{title}</h1>
      <p>{message}</p>
      <button onClick={onRetry}>{retryLabel}</button>
      {exit}
    </Tag>
  );
}

/**
 * The bar that confirms what a workspace just did ("Saved", "Deal sent for review").
 *
 * The live region is always mounted and the bar is separate from it: a screen reader skips a
 * role="status" that arrives already holding its text, which is how the bar itself appears.
 * `children` are extra controls in the bar, before the dismiss button (the dashboard's Undo).
 */
export function WorkspaceNotice({ notice, onDismiss, dismissLabel = "Dismiss notification", children }: { notice: string; onDismiss: () => void; dismissLabel?: string; children?: ReactNode }) {
  return (
    <>
      <div className="sr-only" role="status" aria-live="polite">{notice}</div>
      {notice ? <div className="admin-notice">{notice}{children}<button aria-label={dismissLabel} onClick={onDismiss}>×</button></div> : null}
    </>
  );
}

/**
 * The foot of a workspace page: whatever the workspace says there, then the note that Radar
 * changes. `changeNotice` replaces the English note with a translated one (the dashboard).
 */
export function WorkspaceFooter({ children, changeNotice = <ChangeNotice /> }: { children?: ReactNode; changeNotice?: ReactNode }) {
  return (
    <footer className="workspace-foot">
      {children}
      {changeNotice}
    </footer>
  );
}
