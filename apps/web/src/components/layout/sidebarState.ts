/**
 * AP-REBUILD-01 C1: whether the sidebar is open or a narrow rail of icons. The person's own choice is kept in a cookie
 * of this browser (a display preference, like the language), so the server already renders the right width and nothing
 * moves when a page loads. Without a choice it is a rail while studying or answering a quiz and on screens under
 * 1280 px, and open elsewhere. No imports, so the browser tests can check it directly.
 */
export const SIDEBAR_COOKIE = 'ap_sidebar';
export type SidebarChoice = 'open' | 'rail';
/** `auto`: open or a rail by the width of the screen. */
export type SidebarMode = SidebarChoice | 'auto';

/** From here up an `auto` sidebar is open (Tailwind's `xl`, which the classes below use). */
export const WIDE_SCREEN = '(min-width: 80rem)';

/** Read, Flashcards, Practice and Mock exam (of a module and of the course), and quiz attempts. */
const STUDY_PAGE = /^\/courses\/[^/]+\/(?:activities\/[^/]+\/study|attempts|practice|exam)(?:\/|$)/;

export const isSidebarChoice = (value: unknown): value is SidebarChoice => value === 'open' || value === 'rail';
export const sidebarMode = (choice: SidebarChoice | null, pathname: string): SidebarMode => choice ?? (STUDY_PAGE.test(pathname) ? 'rail' : 'auto');

/** Pages that always have a sidebar, so its place is kept while the session loads. */
export const hasSidebar = (pathname: string) => /^\/(?:admin|courses\/[0-9a-f-]{36})(?:\/|$)/i.test(pathname);

/** Width of the sidebar, and the widest the page beside it may be: a rail gives its room to the content. */
export const SIDEBAR_WIDTH: Record<SidebarMode, string> = { open: 'w-64', rail: 'w-16', auto: 'w-16 xl:w-64' };
export const PAGE_WIDTH: Record<SidebarMode, string> = { open: 'max-w-6xl', rail: 'max-w-6xl lg:max-w-[86rem]', auto: 'max-w-6xl lg:max-w-[86rem] xl:max-w-6xl' };
