"use client";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { StatePanel } from "./ui";

/**
 * Catches an error thrown while one section of the staff workspace draws.
 *
 * Without it a single unexpected value in a single panel (a missing date, say) unmounts the whole
 * page and leaves the framework's "This page couldn't load" screen, with no way to reach any other
 * section. With it, the section says it could not be shown and the rest of the workspace carries on.
 * AdminClient keys it by section, so opening another section starts clean.
 *
 * A class because React has no hook for this.
 */
export default class TabBoundary extends Component<{ title: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // Never swallowed: the browser console keeps the error and where it was thrown.
    console.error(`The ${this.props.title} section failed to render`, error, info.componentStack);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <StatePanel
        kind="error"
        title={`The ${this.props.title} section could not be shown`}
        action={<button type="button" onClick={() => this.setState({ failed: false })}>Try again</button>}
      >
        Something in this section failed to load. The rest of the workspace still works; if it keeps happening, tell a developer which section it was.
      </StatePanel>
    );
  }
}
