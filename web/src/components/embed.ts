import { createContext, type ReactNode } from "react";

/**
 * Connected flows (/flows/:id) reuse the real forms and pages:
 * - InlineDialog: a Dialog renders in place (as a card) instead of a modal,
 *   so a dialog form can be one step of the flow. Dialogs opened inside it
 *   are modal again.
 * - EmbeddedPage: a page's PageHeader renders as a small heading (no
 *   breadcrumbs) because the flow owns the page title.
 * - JourneyEnd: what a flow adds under a guided form's "What happens next"
 *   (the following flow), so the form doesn't need to know the flow.
 */
export const InlineDialog = createContext(false);
export const EmbeddedPage = createContext(false);
export const JourneyEnd = createContext<ReactNode>(null);
