import { useEffect, useState } from 'react';

export function useReducedInterfaceMotion(forced: boolean) {
  const [system, setSystem] = useState(
    () =>
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const change = () => setSystem(preference.matches);
    preference.addEventListener('change', change);
    change();
    return () => preference.removeEventListener('change', change);
  }, []);
  return forced || system;
}
