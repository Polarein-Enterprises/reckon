# Connecting your Notion database to Reckon

This takes about ten minutes. You need to be an admin of the Notion workspace that holds the database, and a founder or admin in Reckon.

## 1. Create an internal integration

1. In Notion, open Settings, then Connections, then "Develop or manage integrations".
2. Create a new integration. Name it "Reckon", pick your workspace, type "Internal".
3. Under Capabilities, tick Read content. Tick Update content only if you want to turn on write-back later. You do not need user information beyond the default.
4. Copy the Internal Integration Secret (it starts with `ntn_` or `secret_`). Treat it like a password.

## 2. Share the database with the integration

Notion integrations see nothing until you share a page with them.

1. Open the database (the task table, not a page that only links to it).
2. Click the three dots at the top right, then Connections, then add "Reckon".
3. If the database sits inside a page, sharing the database itself is enough.

## 3. Paste the token and the link

In Reckon, open the Notion import screen. Paste:

- the integration secret
- the database link (open the database, then Share, then Copy link). A link to a page that contains the database also works; Reckon lists the databases it finds on that page.

Reckon checks the token against the link, stores the token encrypted, and never shows it again. If the database has more than one data source you pick one.

If you run Reckon for yourself only, you can set `NOTION_TOKEN` in the server environment and leave the token field empty.

## 4. Check the mapping

Reckon guesses which Notion property feeds which field and shows ten sample rows. Fix anything that looks wrong.

| Reckon field | What it needs in Notion |
|---|---|
| Title | The title property (always the first column). |
| Status | A Status property, or a Select named like status, state or stage. Each option is mapped to Backlog, To do, In progress, Blocked, In review, Done or Cancelled. Notion's To-do, In progress and Complete groups are used as the starting guess; options named like blocked, on hold, waiting or stuck start as Blocked. |
| Assignee | A Person property. People without a name in Notion show as "Notion user" plus four characters until Notion sends a name. |
| Due date | A Date property named due, deadline, target or similar. If the date is a range, the end date is used. |
| Points | A Number property named points, estimate, effort or size, or a Select with XS, S, M, L, XL. Number becomes the estimate; T-shirt sizes become the task size. Tasks with neither stay unsized, which weakens the forecast. |
| Milestone | A Relation to an epics or milestones database, or a Select named milestone, epic, phase or sprint. Each distinct value becomes a milestone. |
| Priority | A Select named priority. Options like Urgent, High, Medium, Low and P0 to P3 are recognised. |
| Parent task (optional) | A Relation to the same database, such as Notion's Parent item. Rows that name a parent become its subtasks. |
| Blocked reason (optional) | A Text property, or a Select, named like blocker, blocked by, reason or waiting on. Used only for rows whose status maps to Blocked. |

### Subtasks from a parent relation

Turn on sub-items in Notion (the database's three dots, then Sub-items), or add your own Relation property that points at the same database. Reckon suggests a relation to the same database named parent; pick it under Parent task if it did not. Do not pick the reverse relation (Sub-item): it points at children, not the parent.

- Each row that names a parent becomes a subtask of the task imported from that row. The preview shows "Subtask of …" for the sample rows.
- If a row names several parents, the first one is used.
- Order does not matter: a parent that is imported or synced after its subtasks is still linked when it arrives.
- A parent outside the synced database (or not shared with the integration) leaves the task at the top level. A link that would make a loop, such as two rows naming each other, is skipped.
- Leave Parent task empty and every task stays at the top level.

### Blocked status and its reason

Reckon has no separate Blocked status: a blocked task is in progress with a reason, and shows as Blocked. To bring that over from Notion, map one or more status options (On hold, Waiting, Blocked and similar) to Blocked.

- The reason comes from the property mapped under Blocked reason: its text, or the option name for a Select. Long text is cut at 1,000 characters.
- If no reason property is mapped, or it is empty on that row, the reason is "Marked {option} in Notion", for example "Marked On hold in Notion".
- When the row moves to another option, the next sync clears the reason. Both changes appear in the task's history.
- If no option maps to Blocked, sync leaves blocked reasons alone, so a reason you set in Reckon stays.
- With write-back on, Reckon never writes a Blocked option to Notion, and moving a blocked task to In progress in Reckon does not unblock it in Notion.

Then choose Import. Reckon creates the project, imports every row, and freezes baseline version 1 from the imported plan. Cancelled rows and rows without points do not add to the baseline total.

Reckon only reads the properties you mapped. If you later delete a mapped property in Notion, the next sync stops with a clear message instead of blanking that column.

## 5. Keep it in sync

Reckon polls Notion about every ten minutes, and "Sync now" runs a full read. Webhooks make changes appear within a minute or two. They are optional.

### Webhook setup

You need a public HTTPS address for Reckon. For local development, use a tunnel such as `cloudflared` or `ngrok`.

1. In Reckon, Settings, Integrations, Notion, click "Set up webhook". This opens a 10-minute window and shows this integration's webhook URL (`https://YOUR-DOMAIN/api/webhooks/notion/<integration id>.<key>`). Copy it exactly. The key is derived from the server secret, so the URL cannot be guessed from the integration id, and a URL with a key Reckon did not issue gets a 404. A verification token sent to any other URL, including the bare `/api/webhooks/notion`, is dropped.
2. In Notion, open your integration, then the Webhooks tab, then Create a subscription with that URL.
3. Pick these events: page created, page properties updated, page content updated, page moved, page deleted, page undeleted, data source schema updated.
4. Notion sends a one-time verification token to that URL. Reckon stores it encrypted on your pending setup, but does not trust it yet. Click "Show webhook token" in Reckon and paste it into the Verify dialog in Notion, then confirm its last four characters in Reckon. (Operators without the UI: `pnpm --filter @reckon/web exec tsx scripts/notion-webhook-token.ts <integration-id> --confirm <last4>`.)
5. Events signed with the confirmed token are accepted on that URL. The bare `/api/webhooks/notion` still accepts signed events for older subscriptions, but new subscriptions should use the per-integration URL.
6. Optionally set `NOTION_WEBHOOK_VERIFICATION_TOKEN` to the same value. That is the simplest setup for a single-owner install.

Every delivery is checked against its `X-Notion-Signature` header. Requests with a missing or wrong signature get a 401 and are dropped. Notion sends no property values in webhooks, so Reckon always refetches the page from Notion.

Each integration's URL has its own rate limit (300 deliveries a minute, 10 handshakes per 10 minutes) unless `TRUST_PROXY` is set, in which case the limit is per client address. Someone flooding another integration's URL, or the bare URL, cannot slow down yours. A refused delivery gets a 429; the next poll picks up whatever it carried.

If a webhook never arrives, nothing is lost: the poll catches it.

## 6. Write-back (off by default)

In the connection settings you can turn on write-back. When a task's status changes in Reckon, Reckon sets the status property on the Notion page. Last write wins: if the page was changed in Notion since the last sync, Reckon overwrites it and records that in the activity log, with the value it replaced. Add "Update content" to the integration's capabilities first.

## 7. Where to look when something is wrong

- The sync log on the connection shows every run: when, trigger (initial, poll, webhook, manual), counts created, updated and deleted, and the error if any.
- "Notion rejected the token": the secret was copied incompletely or the integration was deleted.
- "Cannot find that link, or it is not shared": repeat step 2.
- "Mapped Notion properties no longer exist": open the mapping and pick the new property.
- "Notion returned no rows for a data source that had rows": access was removed. Reckon deletes nothing in that case. Share the database with the integration again.
- Disconnecting removes the connection and its log and wipes the stored tokens. Tasks already imported stay.

Notion allows about three requests per second per integration. Reckon queues requests and waits when Notion asks it to (Retry-After), so a large first import of a few thousand rows takes a few minutes rather than failing.
