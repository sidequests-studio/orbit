// 0.59 (#19): the quick switcher (Ctrl+K) — chats, channels, voice channels, servers and people, matched loosely
// ("gnrl" finds #general), best matches first, and the places you opened from it lately first when nothing is typed.
export type SwitchTarget = {
  /** Unique per entry, also the "recent" key. */
  key: string;
  kind: 'chat' | 'channel' | 'voice' | 'server' | 'person';
  id: string;
  name: string;
  detail?: string;
  unread?: boolean;
};

/** How well a name matches what was typed: 0 = not at all. */
export function matchScore(name: string, typed: string) {
  // "# general" is matched as "general".
  const text = name.toLowerCase().replace(/^#\s*/, '');
  const query = typed.trim().toLowerCase().replace(/^[#@]/, '');
  if (!query) return 1;
  if (text === query) return 100;
  if (text.startsWith(query)) return 80;
  const words = text.split(/[\s\-_·#,]+/).filter(Boolean);
  if (words.some((word) => word.startsWith(query))) return 60;
  if (text.includes(query)) return 40;
  // Every typed letter, in order (initials and short forms).
  let at = 0;
  for (const char of query) {
    at = text.indexOf(char, at);
    if (at < 0) return 0;
    at++;
  }
  return 10;
}

const KIND_ORDER: Record<SwitchTarget['kind'], number> = {
  chat: 0,
  channel: 1,
  server: 2,
  voice: 3,
  person: 4,
};
export function rankTargets(targets: SwitchTarget[], typed: string, recent: string[], limit = 20) {
  const query = typed.trim();
  return targets
    .map((target) => {
      const score =
        matchScore(target.name, query) || (target.detail ? matchScore(target.detail, query) / 4 : 0);
      const recency = recent.indexOf(target.key);
      return { target, score, recency: recency < 0 ? Infinity : recency };
    })
    .filter((entry) => entry.score > 0)
    .sort(
      (a, b) =>
        (query ? b.score - a.score : 0) ||
        a.recency - b.recency ||
        +!!b.target.unread - +!!a.target.unread ||
        KIND_ORDER[a.target.kind] - KIND_ORDER[b.target.kind] ||
        a.target.name.localeCompare(b.target.name),
    )
    .slice(0, limit)
    .map((entry) => entry.target);
}

const recentKey = (userId: string) => `orbit-switcher-recent:${userId}`;
export function readRecent(userId: string): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(recentKey(userId)) ?? '[]');
    return Array.isArray(value) ? value.filter((item) => typeof item === 'string').slice(0, 12) : [];
  } catch {
    return [];
  }
}
export function rememberRecent(userId: string, key: string) {
  try {
    localStorage.setItem(
      recentKey(userId),
      JSON.stringify([key, ...readRecent(userId).filter((item) => item !== key)].slice(0, 12)),
    );
  } catch {
    // Only the order is lost.
  }
}
