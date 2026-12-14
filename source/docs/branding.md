# Configure the application branding

Orbit is the default display name. Branding can change without changing account data, session handling, or the installed application's identity.

For a source build, open `branding.json` in the project root. Edit `name` (1–40 characters), `mark` (1–3 characters), `tagline` (up to 140 characters), and `accent` (a six-digit hex color). Run `pnpm build` and restart the app. `pnpm verify:branding` validates the configuration separately. The build refuses malformed values. Use your own names and artwork.

For an installed desktop app or built standalone server, these optional environment variables override the bundled defaults at startup:

```powershell
$env:NEXUS_BRAND_NAME = 'Gather'
$env:NEXUS_BRAND_MARK = 'G'
$env:NEXUS_BRAND_TAGLINE = 'Your people, your conversations.'
$env:NEXUS_BRAND_ACCENT = '#4FDBCC'
```

Launch the desktop app from that same terminal, or start the standalone server with `pnpm start`. For a service, put the variables in its private environment file and restart the service. They are ordinary public branding values, not secrets. Changing `branding.json` beside an already compiled cloud bundle does not rebuild it; use environment overrides or make a new source build.

The host exposes this public configuration through `/api/branding`. Clients use it for sign-in/loading screens, browser and desktop window titles, and notification titles. The desktop chooser uses the local installation's configuration; after connecting, the client's screens use the selected host's branding. The logo text chooses a readable foreground against the configured accent. Branding is cached per host origin for offline startup, with safe default values when the cache or response is invalid.

The Windows installer name, application ID, data directory, native icon, and internal protocol/event names retain the Orbit identity. For a custom source distribution, the native icon is supplied by `assets/nexus.ico` and the installer display name is controlled by `build.productName` in `package.json`; packaging helpers and installer validation currently assume the Orbit artifact names. Keep the installation identity stable when updating an existing installation. Personal theme and accent settings still take precedence inside signed-in conversations.
