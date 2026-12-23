/** Menu pages last opened by a user in this browser, newest first (Modules page). */
export interface RecentPage {
  id: string;
  at: number;
}
const MAX = 10;
const key = (userId: string) => `mes.recentPages.${userId}`;

export function recentPages(userId: string): RecentPage[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(key(userId)) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is RecentPage => typeof x?.id === "string" && typeof x?.at === "number") : [];
  } catch {
    return [];
  }
}

export function recordRecentPage(userId: string, id: string) {
  try {
    localStorage.setItem(key(userId), JSON.stringify([{ id, at: Date.now() }, ...recentPages(userId).filter((x) => x.id !== id)].slice(0, MAX)));
  } catch {
    /* storage unavailable: nothing is remembered */
  }
}
