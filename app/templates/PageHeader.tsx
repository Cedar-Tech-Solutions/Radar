import type { HTMLAttributes, ReactNode } from "react";

type PageHeaderProps = Omit<HTMLAttributes<HTMLElement>, "title"> & {
  /** A way back up, above everything else: a city topic page's link to its city guide. */
  crumbs?: ReactNode;
  /** The short label above the title: what kind of page this is, or when it was last updated. */
  kicker?: ReactNode;
  /** The page's one <h1>. */
  title: ReactNode;
  /** The opening paragraph under the title. */
  lead?: ReactNode;
  /** "compact" is for a page that is mostly a list of links and wants a small heading. */
  size?: "page" | "compact";
};

/**
 * The top of every public page: label, title, opening paragraph, in that order and at one size.
 *
 * Each page used to write these three by hand, and each had drifted to its own: an 88px title on
 * the legal pages, 90px on the restaurant and creator pages, 64px on Pro and the city index. The
 * sizes now come from one rule (the "Page headings" block in app/clean-ui.css) that reads the
 * `page-head` class this component puts on its <header>, so a page cannot pick its own.
 *
 * `className` keeps a page's own hook for what sits around the heading (`pro-hero`, `city-hero`),
 * `children` is anything the page shows inside the heading block after the lead (Pro's upgrade
 * button, a city guide's figures), and any other attribute is passed to the <header>.
 */
export default function PageHeader({ crumbs, kicker, title, lead, size = "page", className, children, ...rest }: PageHeaderProps) {
  return (
    <header className={className ? `page-head ${className}` : "page-head"} data-size={size} {...rest}>
      {crumbs}
      {kicker ? <span className="kicker">{kicker}</span> : null}
      <h1>{title}</h1>
      {lead ? <p className="lead page-lead">{lead}</p> : null}
      {children}
    </header>
  );
}
