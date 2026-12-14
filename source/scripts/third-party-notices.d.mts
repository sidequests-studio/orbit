import type { Plugin } from 'vite';

export function packageDirOf(moduleId: string): string | null;
export function dependencyClosure(root: string, names: string[], dirs?: string[]): Set<string>;
export function noticesText(dirs: Iterable<string>): string;
export function thirdPartyNotices(): Plugin;
