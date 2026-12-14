export type AppBranding = { name: string; mark: string; tagline: string; accent: string };
export function resolveBranding(value?: unknown): AppBranding;
export const DEFAULT_BRANDING: AppBranding;
export function brandingFromEnv(env: NodeJS.ProcessEnv): AppBranding;
