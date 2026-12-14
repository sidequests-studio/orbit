/* eslint-disable @typescript-eslint/no-require-imports -- a plain Node script, run directly. */
// 0.70.2 (phones, step 3): the Android app — a Trusted Web Activity: Chrome showing the online server full-screen,
// with Orbit's name and icon. Run from source/: node scripts/build-android.cjs https://YOURNAME.duckdns.org
// Needs Bubblewrap, Java 17 and the Android SDK in %USERPROFILE%\.bubblewrap, and the signing key (orbit-android.keystore
// + keystore-password.txt) in D:\orbit-android or ORBIT_ANDROID_KEY_DIR — never in the project.
// Writes release/Orbit-<version>.apk. The server must send /.well-known/assetlinks.json (server/androidApp.ts) with
// this key's fingerprint, or Android shows the app with Chrome's address bar.
const fs = require('fs');
const os = require('os');
const path = require('path');

const PACKAGE_ID = 'studio.sidequests.orbit';
const KEY_ALIAS = 'orbit';
const home = path.join(os.homedir(), '.bubblewrap');
const keyDir = process.env.ORBIT_ANDROID_KEY_DIR || 'D:\\orbit-android';
const core = require(path.join(home, 'cli', 'node_modules', '@bubblewrap', 'core'));

async function main() {
  const origin = new URL(process.argv[2] ?? '');
  if (origin.protocol !== 'https:') throw new Error('Give the online server as https://…');
  const version = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version;
  const [major, minor, patch] = version.split('.').map(Number);
  const keystore = path.join(keyDir, 'orbit-android.keystore');
  const password = fs.readFileSync(path.join(keyDir, 'keystore-password.txt'), 'utf8').trim();
  const project = path.join(home, 'orbit-twa');
  const log = new core.ConsoleLog('orbit-android');

  const manifest = await core.TwaManifest.fromWebManifest(new URL('/manifest.webmanifest', origin).href);
  Object.assign(manifest, {
    packageId: PACKAGE_ID,
    name: 'Orbit',
    launcherName: 'Orbit',
    appVersionName: version,
    appVersionCode: major * 1_000_000 + minor * 1000 + patch, // 0.70.2 → 70002; Android needs it to only go up
    signingKey: { path: keystore, alias: KEY_ALIAS },
    // 0.70.3: Android's splash screen fades into Orbit's first frame (the same logo) instead of cutting.
    splashScreenFadeOutDuration: 500,
  });
  const problem = await manifest.validate();
  if (problem) throw new Error(problem);
  fs.mkdirSync(project, { recursive: true });
  await manifest.saveToFile(path.join(project, 'twa-manifest.json'));
  await new core.TwaGenerator().createTwaProject(project, manifest, log);

  const config = new core.Config(path.join(home, 'jdk', 'jdk-17.0.11+9'), path.join(home, 'android_sdk'));
  const jdk = new core.JdkHelper(process, config);
  const sdk = await core.AndroidSdkTools.create(process, config, jdk, log);
  process.chdir(project); // zipalign and apksigner take paths from here
  const gradle = new core.GradleWrapper(process, sdk, project);
  // The full path: Windows may be set not to run programs from the current folder (NoDefaultCurrentDirectoryInExePath).
  gradle.gradleCmd = `"${path.join(project, process.platform === 'win32' ? 'gradlew.bat' : 'gradlew')}"`;
  await gradle.assembleRelease();
  const unsigned = 'app/build/outputs/apk/release/app-release-unsigned.apk';
  await sdk.zipalignOnlyVerification(unsigned);
  const out = path.join(__dirname, '..', 'release', `Orbit-${version}.apk`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  await sdk.apksigner(`"${keystore}"`, `"${password}"`, KEY_ALIAS, `"${password}"`, unsigned, `"${out}"`);
  log.info(`Wrote ${out}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
