import { createContext, useContext, useEffect, useState, type ReactNode, type CSSProperties } from 'react';
import { useQuery } from '@tanstack/react-query';
import { DEFAULT_BRANDING, resolveBranding, type AppBranding } from '../shared/branding';
import { api } from './api';
import { accessibleAccent, contrastRatio } from './appearance';

const CACHE_KEY = 'nexus-branding:v1';
const BrandingContext = createContext<AppBranding>(DEFAULT_BRANDING);
/** 0.50: the app was renamed from Nexus to Orbit. A host that still sends the old default name shows the new one. */
const OLD_DEFAULT_NAME = ['Ne', 'xus'].join(''); // kept apart so a project-wide rename can't change it again
const renamed = (value: AppBranding): AppBranding =>
  value.name === OLD_DEFAULT_NAME
    ? {
        ...value,
        name: DEFAULT_BRANDING.name,
        mark: DEFAULT_BRANDING.mark,
        tagline: DEFAULT_BRANDING.tagline,
      }
    : value;
function cachedBranding() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? renamed(resolveBranding(JSON.parse(raw))) : DEFAULT_BRANDING;
  } catch {
    return DEFAULT_BRANDING;
  }
}
export function BrandingProvider({ children }: { children: ReactNode }) {
  const [branding, setBranding] = useState(cachedBranding);
  const query = useQuery({
    queryKey: ['branding'],
    queryFn: () => api<AppBranding>('/branding'),
    retry: false,
    staleTime: 60_000,
  });
  useEffect(() => {
    if (!query.data) return;
    try {
      const value = renamed(resolveBranding(query.data));
      setBranding(value);
      try {
        localStorage.setItem(CACHE_KEY, JSON.stringify(value));
      } catch {
        /* Public branding can still be displayed without a local cache. */
      }
    } catch {
      /* A malformed host response cannot inject styles or break sign-in. */
    }
  }, [query.data]);
  useEffect(() => {
    document.title = branding.name;
  }, [branding.name]);
  return <BrandingContext.Provider value={branding}>{children}</BrandingContext.Provider>;
}
export const useBranding = () => useContext(BrandingContext);
export function brandControlStyle(branding: AppBranding): CSSProperties {
  return {
    '--accent': branding.accent,
    '--accent-strong': branding.accent,
    '--accent-on':
      contrastRatio(branding.accent, '#FFFFFF') >= contrastRatio(branding.accent, '#000000')
        ? '#FFFFFF'
        : '#000000',
    '--accent-link': accessibleAccent('midnight', branding.accent)?.accent,
  } as CSSProperties;
}
