/* eslint-disable @typescript-eslint/no-require-imports -- a plain Node script, run directly. */
// 0.74.0: builds Orbit's Android app (source/android). Run from source/:
//   node scripts/build-android-app.cjs                                → release/Orbit-<version>.apk
//   node scripts/build-android-app.cjs https://YOURNAME.duckdns.org   → release/Orbit-<version>-preset.apk
// 1.0.0: without an address it's the app for everyone: it asks which Orbit server to join, and has no
// notifications while closed (Firebase only reaches an app from a server set up with the same Firebase project).
// With one, the app opens that server first and has notifications; "Change server…" still picks another.
// Uses Java 17 and the Android SDK in %USERPROFILE%\.bubblewrap (set up for 0.70.2), and from D:\orbit-android (or
// ORBIT_ANDROID_KEY_DIR) the signing key and, for notifications, google-services.json — none of them in the project.
// Writes release/Orbit-<version>[-preset].apk, signed with the same key as every earlier Orbit app (so it installs over them).
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PACKAGE_ID = 'studio.sidequests.orbit';
const KEY_ALIAS = 'orbit';
const BUILD_TOOLS = '36.1.0';
const windows = process.platform === 'win32';
const home = path.join(os.homedir(), '.bubblewrap');
const jdk = path.join(home, 'jdk', 'jdk-17.0.11+9');
const sdk = path.join(home, 'android_sdk');
const keyDir = process.env.ORBIT_ANDROID_KEY_DIR || 'D:\\orbit-android';
const project = path.join(__dirname, '..', 'android');

/** The few values Firebase reads at start, from google-services.json, as resources in the build folder. */
function firebaseResources(folder) {
  const file = path.join(keyDir, 'google-services.json');
  if (!fs.existsSync(file)) {
    console.warn(`No ${file}: the app is built without notifications (Firebase).`);
    return null;
  }
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  const client = config.client?.find(
    (entry) => entry.client_info?.android_client_info?.package_name === PACKAGE_ID,
  );
  if (!client) throw new Error(`google-services.json has no Android app "${PACKAGE_ID}"`);
  const values = {
    google_app_id: client.client_info.mobilesdk_app_id,
    gcm_defaultSenderId: config.project_info?.project_number,
    google_api_key: client.api_key?.[0]?.current_key,
    project_id: config.project_info?.project_id,
  };
  for (const [name, value] of Object.entries(values))
    if (typeof value !== 'string' || !/^[\w:.-]+$/.test(value))
      throw new Error(`google-services.json: no ${name}`);
  fs.mkdirSync(path.join(folder, 'values'), { recursive: true });
  const strings = Object.entries(values)
    .map(([name, value]) => `  <string name="${name}" translatable="false">${value}</string>`)
    .join('\n');
  fs.writeFileSync(path.join(folder, 'values', 'firebase.xml'), `<resources>\n${strings}\n</resources>\n`);
  return folder;
}

/** A program from the SDK or the project; Windows runs .bat files only through its shell. */
function run(program, args, options = {}) {
  const quoted = windows ? args.map((arg) => (/[\s"&|<>^]/.test(arg) ? `"${arg}"` : arg)) : args;
  execFileSync(windows && program.endsWith('.bat') ? `"${program}"` : program, quoted, {
    stdio: 'inherit',
    shell: windows && program.endsWith('.bat'),
    env: { ...process.env, JAVA_HOME: jdk, ANDROID_HOME: sdk },
    ...options,
  });
}

function main() {
  const origin = process.argv[2] ? new URL(process.argv[2]) : null;
  if (origin && origin.protocol !== 'https:')
    throw new Error('Give the server as https://…, or no address at all');
  const version = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version;
  const [major, minor, patch] = version.split('.').map(Number);
  const versionCode = major * 1_000_000 + minor * 1000 + patch; // 0.74.0 → 74000; Android needs it to only go up
  const build = path.join(project, 'app', 'build');
  const firebase = origin ? firebaseResources(path.join(build, 'firebase-res')) : null;
  fs.mkdirSync(path.join(project, 'app', 'src', 'firebase-none'), { recursive: true });
  fs.writeFileSync(path.join(project, 'local.properties'), `sdk.dir=${sdk.replace(/\\/g, '\\\\')}\n`);

  run(
    path.join(project, windows ? 'gradlew.bat' : 'gradlew'),
    [
      'assembleRelease',
      '--console=plain',
      ...(origin ? [`-PorbitOrigin=${origin.origin}`] : []),
      `-PorbitVersionName=${version}`,
      `-PorbitVersionCode=${versionCode}`,
      ...(firebase ? [`-PorbitFirebaseRes=${firebase}`] : []),
    ],
    { cwd: project },
  );

  const tools = path.join(sdk, 'build-tools', BUILD_TOOLS);
  const unsigned = path.join(build, 'outputs', 'apk', 'release', 'app-release-unsigned.apk');
  const aligned = path.join(build, 'orbit-aligned.apk');
  const out = path.join(__dirname, '..', 'release', `Orbit-${version}${origin ? '-preset' : ''}.apk`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  run(path.join(tools, windows ? 'zipalign.exe' : 'zipalign'), ['-f', '-p', '4', unsigned, aligned]);
  // The password is read from its file by apksigner itself: it never appears on a command line.
  const password = `file:${path.join(keyDir, 'keystore-password.txt')}`;
  const signer = path.join(tools, windows ? 'apksigner.bat' : 'apksigner');
  run(signer, [
    'sign',
    '--ks',
    path.join(keyDir, 'orbit-android.keystore'),
    '--ks-key-alias',
    KEY_ALIAS,
    '--ks-pass',
    password, // the key has the same password (apksigner tries it)
    '--out',
    out,
    aligned,
  ]);
  run(signer, ['verify', out]);
  console.log(
    `Wrote ${out} (version ${version}, code ${versionCode}${firebase ? ', with notifications' : ''})`,
  );
}

main();
