import { brandingFromEnv } from '../shared/branding.mjs';
try {
  const branding = brandingFromEnv(process.env);
  console.log(`Branding verified: ${branding.name}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Invalid branding configuration.');
  process.exitCode = 1;
}
