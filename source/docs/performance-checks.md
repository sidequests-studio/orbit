# Reproducing the local history and call checks

Use the source folder with dependencies, the built UI, and the pinned Windows LiveKit binary available. Run these individually when comparing timings; other programs and simultaneous tests affect the results.

## Stored history and offline reading

```powershell
pnpm build
$env:PLAYWRIGHT_JSON_OUTPUT_NAME='work/history-report.json'
pnpm exec playwright test tests/large-history.spec.ts --workers=1 --reporter=line,json --output work/history-check
```

This fixture seeds 20,000 root messages and 1,000 replies directly in a temporary database. It checks latest/around/oldest API windows, indexed and phrase search, unread counts, unauthorized access, every root ID across 400 storage pages, and the actual Windows desktop. Keyboard search opens the exact old message or reply. After API access is interrupted and the page is reloaded, those visited records remain readable from local storage.

The JSON attachment records measured timings and initial rendered row counts. The storage walk uses the repository directly to avoid exhausting the independent HTTP account limit. This does not demonstrate 21,000 messages being sent through the messaging API or hundreds of pages loaded simultaneously in the client. The 200-message live-stream scenario is a separate check.

## Deep loaded history and upgrades

```powershell
pnpm exec playwright test tests/live-history.spec.ts tests/offline-cache-upgrade.spec.ts --workers=1 --output work/live-history-check
```

The live fixture seeds 4,000 stored messages, then loads 71 actual history pages in the browser. While the reader stays in an old page, an edit, pin, reaction, and new message arrive. It checks bounded live requests, no repeated history GETs, no rate-limit response, retained cached messages, and the reading position. The JSON attachment records the result. This is a local browser check, with database-seeded history.

The upgrade fixture creates a genuine version-two IndexedDB cache before loading the app. It verifies that version three retains older visited messages, leaves another account's cache and pending item intact, and reads the visited records after API access is interrupted.

## Deep paged feeds

```powershell
pnpm exec playwright test tests/paged-feed-refresh.spec.ts --workers=1 --output work/feed-check
```

Each of the notification, shared-file, and activity fixtures seeds 1,500 messages and file metadata, then loads 45 actual pages (1,350 items). It edits a loaded row and sends a new message with a real uploaded file through the API. The refresh must retain every old item, add the new result without duplicates, keep the reading position within two pixels, and avoid rate-limit responses. Reports include page/item counts, refresh requests, and the measured position shift. Fixture file metadata is seeded; only the newly uploaded file comes through the real upload endpoint.

A separate unit scenario refreshes 300 loaded feed pages while live message requests share the same scheduler. It checks the aggregate request budget and completion without a whole-history query refetch. These are local and controlled checks; user actions can still consume the host's independent request limit.

## Eight clients through Orbit

```powershell
$env:NEXUS_TEST_LIVEKIT_NATIVE='1'
$env:NEXUS_SFU_UI_PARTICIPANTS='8'
pnpm exec playwright test tests/sfu-ui.spec.ts --workers=1 --output work/eight-client-ui
```

Eight isolated browser clients join through the real Orbit UI, enable cameras, and check live remote audio/video tracks. The owner then leaves and participant counts update. The default is two participants; the fixture permits two to eight.

## Ten-minute media flow

```powershell
$env:NEXUS_TEST_LIVEKIT_NATIVE='1'
$env:NEXUS_SFU_PARTICIPANTS='8'
$env:NEXUS_SFU_SOAK_SECONDS='600'
$env:PLAYWRIGHT_JSON_OUTPUT_NAME='work/media-report.json'
pnpm exec playwright test tests/sfu.spec.ts --workers=1 --reporter=line,json --output work/media-check
```

This SFU fixture uses Orbit-issued grants and the installed LiveKit SDK. The default is five participants, and the fixture permits five to eight. An optional soak lasts 60–600 seconds. Each client receives a microphone and camera track from every other client. Sampling checks incoming bytes and increasing decoded-video frame counts; the report is saved even if the soak fails. Every player is kept in view because browsers can suspend decoding of off-screen video. The test also checks participant departure.

All call devices are simulated and all clients and the SFU run on this Windows PC. These checks do not prove audible speech, real cameras/speakers, system audio, internet/LAN/VPN traversal, hours of reliability, or production capacity. Fresh account registration is kept within the host's eight-per-minute limit. Clear the NEXUS_SFU_* variables or open a new terminal afterward to restore default fixture sizes.
