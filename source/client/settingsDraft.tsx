// 0.53 (#49): each section of Settings keeps its changes as a draft and registers here, so the dialog saves (or
// undoes) all of them together. Since 0.66.1 the dialog saves them by itself a moment after a change.
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

type Section = { dirty: boolean; save: () => Promise<void> | void; discard: () => void };
type Host = { set: (id: string, section: Section | null) => void };

const SettingsDraftContext = createContext<Host | null>(null);

/** Owned by the Settings dialog: knows which sections have unsaved changes. */
export function useSettingsDraftHost() {
  const sections = useRef(new Map<string, Section>());
  const [dirtyIds, setDirtyIds] = useState('');
  const host = useMemo<Host>(
    () => ({
      set(id, section) {
        if (section) sections.current.set(id, section);
        else sections.current.delete(id);
        setDirtyIds(
          [...sections.current]
            .filter(([, entry]) => entry.dirty)
            .map(([key]) => key)
            .sort()
            .join(','),
        );
      },
    }),
    [],
  );
  return {
    host,
    dirty: !!dirtyIds,
    /** Saves every section with changes at the same time; throws the first failure once all have tried. */
    async saveAll() {
      const results = await Promise.allSettled(
        [...sections.current.values()].filter((section) => section.dirty).map((section) => section.save()),
      );
      const failed = results.find((result) => result.status === 'rejected');
      if (failed) throw failed.reason;
    },
    discardAll() {
      for (const section of [...sections.current.values()]) if (section.dirty) section.discard();
    },
  };
}

export function SettingsDraftProvider({ host, children }: { host: Host; children: ReactNode }) {
  return <SettingsDraftContext.Provider value={host}>{children}</SettingsDraftContext.Provider>;
}

/**
 * A section of Settings with a draft. Outside Settings (no host) there is nothing to wait for, so the
 * section saves at once — callers check `drafting`.
 */
export function useSettingsSection(id: string, section: Section) {
  const host = useContext(SettingsDraftContext);
  const latest = useRef(section);
  useEffect(() => {
    latest.current = section;
  });
  useEffect(() => {
    host?.set(id, {
      dirty: section.dirty,
      save: () => latest.current.save(),
      discard: () => latest.current.discard(),
    });
  }, [host, id, section.dirty]);
  useEffect(() => () => host?.set(id, null), [host, id]);
  return { drafting: !!host };
}
