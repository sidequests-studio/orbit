# GIF catalog (0.29 development source)

The GIF picker includes an account-free Wikimedia Commons search. No API key or external service account is required. Commons primarily contains educational and illustrative animations. Searches return up to 12 supported GIFs; files without usable author/license information or with additional restrictions are excluded.

## Use

1. Open **Saved GIFs and stickers** beside the message composer.
2. Select **GIFs**, then **Search online**.
3. Enter a search such as `cats`, then press Enter or **Search**.
4. Check the source/license links and select **Save GIF**. The picker returns to **My GIFs**.
5. Select the saved GIF to insert it, then send the message.

Saved GIFs retain their title, author, credit, source page, original image URL and license. Attribution is displayed in the saved library and under sent/forwarded GIF images. Deleting the library item or its original message preserves the file and attribution while a sent or forwarded copy still refers to it. Database restart preserves those records.

The existing saved-media limits remain **10 MiB per image** and **100 items per account**. These files count toward account and host upload quotas. Ordinary attachments retain their separate **500 MiB** limit.

## Provider and import behavior

- The host sends the search to Wikimedia. Users' login cookies, authentication headers and private files are not forwarded to Wikimedia.
- File-namespace search is restricted to GIF MIME type. Search operators in user input are removed before the host adds its fixed filter.
- The only download destination is HTTPS `upload.wikimedia.org/wikipedia/commons/<hash>/<hash>/<file>.gif`. Redirects, arbitrary URLs, credentials, unusual ports, SVG/HTML and non-GIF MIME responses are rejected.
- Wikimedia's known `utm_source`, `utm_campaign` and `utm_content` parameters are removed. Historical HTTP links to supported license sites are converted to HTTPS; they are not fetched by the host.
- Responses are streamed with byte limits and a 12-second fetch timeout. GIF container structure, dimensions, frame count, frame pixel budget, size and reported dimensions are checked before serving or saving. Limits include 8192 pixels per dimension, 16,777,216 pixels per frame, 1000 frames and 200 million frame pixels in total.
- Up to four upstream requests run at once, with a bounded queue of twelve and a 15-second queue timeout. This lets a normal preview grid load without rejecting its first burst of requests.
- Search results are cached for five minutes (50 queries maximum). Validated GIF cache is bounded to 32 MiB. Searches are coalesced, and upstream 429/503 responses trigger bounded Retry-After backoff with an explicit unavailable message.
- Results use opaque account-bound UUIDs and expire after 15 minutes. A result from another account cannot be previewed or imported. Limits include 20 searches and 36 preview/import requests per account per minute, 96 active results per account, and 4096 results across the host.
- Import retries share one in-flight operation and return its saved result. If the user subsequently removes that library item, another import saves it again instead of returning an item that no longer exists.
- Imports recheck remaining quotas, including ordinary uploads currently in flight. An exclusive file write, disk flush and SQLite transaction commit the source file, library row and provenance. A failed commit removes the new file when the filesystem permits cleanup.
- The desktop trusted-interface handler permits only GIF MIME data on the exact preview UUID route, bounded to 10 MiB. Its existing interface-source and API script/HTML restrictions remain active. The client derives its preview route from the UUID and checks attribution URLs before rendering links.

## Persistence and integration

`gifCatalogMigration` is appended to the versioned migration list. `createGifCatalogStorage` is a SQLite adapter; it does not create unversioned tables during route registration. Provenance is keyed to the physical source attachment. DTO lookup follows `relative_path`, so saved, sent and forwarded aliases share attribution. The existing file repository retains the source row until all references are released; provenance is removed when that final source is queued for deletion.

`registerGifCatalog` registers authenticated search, preview and import routes. The host supplies its user authorization callback, quota-aware save callback, and `savedExists` lookup for retry handling. `NexusOptions.gifCatalogProvider` allows a deterministic provider in tests; the default runtime uses Wikimedia.

## Evidence and limits

Focused provider, storage, full-host, client and trusted-desktop tests cover unsafe URLs/responses, license normalization, truncated/oversized images, backoff, concurrent grids, retries, account isolation, quotas, rollback cleanup, send/forward, library/original-message deletion, final cleanup and restart. The Electron UI test uses a temporary Wikimedia fixture while exercising the real application, host, authentication, picker, imports, database, send/forward and reload.

A separate live provider check on 2026-10-13 returned eight supported results for `cats` and downloaded/validated `Sleeping-cat.gif` (1,593,765 bytes, GIF89a). This is one successful availability check; Wikimedia can rate-limit or become unavailable. The feature displays that condition instead of supplying invented results. Provider license metadata is retained; no independent licensing audit has been performed.

Final affected validation passed: 18 unit/API/client checks across six files, TypeScript checking, affected-file lint, production build, and two Electron desktop scenarios (GIF catalog and existing saved-media/offline queue flow, 8.4 seconds each). Rendered search/library/message screenshots were inspected. These desktop scenarios use isolated test accounts and profiles on one PC. They are not a new packaged installer or an online deployment.

This is implemented in the **0.29.0-dev.2 working source**. The preserved 0.28.1 installer and archives do not contain it. End-to-end encryption was removed from the current source. No new installer or online deployment was created for this feature.
