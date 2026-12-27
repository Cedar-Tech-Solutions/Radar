import type { HTMLAttributes, ReactNode, Ref } from "react";

type CardHeadProps = {
  /** The short label above the title, where it says something the title does not. */
  kicker?: ReactNode;
  /** The card's <h2>. */
  title: ReactNode;
  /** An id for the <h2>, so the card can be named by it (aria-labelledby). */
  titleId?: string;
  /** Controls or a status on the right: a button, a link, a count. */
  actions?: ReactNode;
  /** A card's own hook on the heading row. */
  className?: string;
  /** One line under the title. */
  children?: ReactNode;
};

/**
 * The heading of a card inside a workspace: label, title, a line under it, and controls on the right.
 *
 * There were two of these. The dashboard and the partner portals wrote `portal-card-head` by hand,
 * with a 22px display title; the staff workspace had its own PanelHeader, a 17px title, and used
 * both, so two cards on one staff tab could carry different headings. This is the one markup.
 * Its size is set by where it is, not by the page: compact in the staff workspace, where a tab
 * holds many cards, and the display size everywhere else (the "Cards" block in app/clean-ui.css).
 */
export function CardHead({ kicker, title, titleId, actions, className, children }: CardHeadProps) {
  return (
    <div className={className ? `portal-card-head ${className}` : "portal-card-head"}>
      <div>
        {kicker ? <span className="kicker">{kicker}</span> : null}
        <h2 id={titleId}>{title}</h2>
        {children ? <p className="dash-card-note">{children}</p> : null}
      </div>
      {actions ? <div className="portal-card-actions">{actions}</div> : null}
    </div>
  );
}

type CardProps = HTMLAttributes<HTMLElement> & { ref?: Ref<HTMLElement> };

/**
 * A card: the bordered panel every workspace lays its content out in. `className` adds a card's own
 * hook beside `portal-card`; anything else (id, aria-labelledby, ref) goes to the <section>.
 */
export function Card({ className, children, ...rest }: CardProps) {
  return <section className={className ? `portal-card ${className}` : "portal-card"} {...rest}>{children}</section>;
}

/**
 * What a card shows when it has nothing to show yet: a mark, what is missing, and what to do about
 * it. `art` is an icon or the radar mark; `action` is the next step, when there is one.
 *
 * For a whole card or panel. A list that is empty says so in a line (ListEmpty, in
 * app/(operator)/ListScope.tsx), and the staff workspace's loading, empty and failed panels are
 * StatePanel (app/(operator)/admin/ui.tsx).
 */
export function EmptyState({ art, title, children, action }: { art?: ReactNode; title: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="portal-empty">
      {art}
      <h3>{title}</h3>
      {children ? <p>{children}</p> : null}
      {action}
    </div>
  );
}
