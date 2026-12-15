# banner.arito through account.arito Remote MCP

Use account.arito's Remote MCP hub to manage circle-wide and work-specific image and video banners from an AI client.

## Connect

Add this URL to an MCP client that supports remote HTTP servers:

```text
https://account.releasekit.example.com/mcp
```

The client discovers OAuth automatically. Sign in with the existing account.arito browser session, then approve the requested scopes. No Client secret or manual OAuth endpoint configuration is required.

## Scopes

- `banners.read`: List accessible works, banners, and public JSON URLs.
- `banners.write`: Create, update, and delete banners. This scope also requires `banners.read`.

account.arito applies `banner.view`, `banner.create`, `banner.update`, and `banner.delete` permissions to every operation.

## Tools

- `banner_list_works`: Return accessible works and their public JSON URLs.
- `banner_list_circles`: Return accessible circles.
- `banner_list_banners`: Return banners in one accessible work or all accessible works, including each banner's `name` and `paused` state.
- `banner_list_circle_banners`: Return circle-wide banners for one accessible circle.
- `banner_create_banner`: Upload a work-specific banner with a destination URL, priority, optional display period, optional admin-only `name`, and optional `paused` state.
- `banner_create_circle_banner`: Upload a banner shown across all works in a circle.
- `banner_update_banner`: Change a banner's destination, media, `name`, `paused` state (pause or resume publication without changing the display period), priority, or display period.
- `banner_delete_banner`: Remove a banner and confirm public cache invalidation. Stored media is removed by scheduled cleanup, with durable retries. Ask for explicit confirmation before calling this destructive tool.
- `banner_get_public_url`: Return the stable public JSON URL for a work and locale, plus `li1FixedUrl` when an li1 fixed URL has already been issued in the banner dashboard (otherwise `null`).
- `banner_get_note`: Return the work-specific memo, or the circle-wide memo when `workId` is omitted. Returns `null` when no memo exists.
- `banner_update_note`: Save the work-specific or circle-wide memo. Pass the memo's `updatedAt` from `banner_get_note` as `expectedUpdatedAt`, or `null` when creating it; an empty body deletes the memo.

`name` is shown only in the dashboard and MCP responses; it never appears in the public JSON. A paused banner is excluded from the public JSON and its media URLs return 404 until it is resumed.

Set each work's available and primary languages with `set_work_languages`. Banner tools use that account.arito setting directly.

## Saved changes and pending cache invalidation

Updates and deletes wait at most five seconds for their public cache invalidation after the database change commits. Success confirms that invalidation; media cleanup does not delay the request.

`CACHE_PURGE_PENDING` (503) and `CACHE_PURGE_FAILED` (500) include `mutationSaved: true` and `cachePurgePending: true` when the change has committed. Scheduled cleanup retries that durable obligation. These errors do not mean the database change was undone.

For a delete, retry the same banner ID and `expectedUpdatedAt`. The retry checks the current circle/work authorization and delete permission again. Confirmed deletion results are retained for 30 days after deletion; unconfirmed cache obligations do not expire. For an update, fetch the latest banner before sending another edit because the saved version has already advanced.

The MCP `tools/list` response is authoritative. See the [account.arito integration setup](https://account.releasekit.example.com/docs/integrations/setup.md) for the shared API, scopes, and live tool catalog.

## Verification

1. Connect to `https://account.releasekit.example.com/mcp`.
2. Complete account.arito authorization in the browser.
3. Call `banner_list_works`.
4. Confirm that only authorized works and operations are available.

Never copy access tokens into source code, commits, logs, public documents, or AI conversation history.
