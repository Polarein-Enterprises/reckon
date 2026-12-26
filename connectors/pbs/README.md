# Connecting PBS to Reckon

Reckon runs on its own port (`pnpm engine`, http://127.0.0.1:3300). PBS only knows its address. No calculation, model or chart of Reckon is kept in PBS.

1. PBS's server sends the task table to `POST /v1/report` and gets the report.
2. PBS's page loads Reckon's drawing code from `/ui.js` and `/ui.css` when a report shows.

These files replace the ones of the same name in PBS's `src/modules/reckon` (delete `engine/client.ts`, which `engine/client.tsx` replaces). PBS's `.env`:

```
RECKON_ENGINE_URL=http://127.0.0.1:3300              # the address PBS's server uses
NEXT_PUBLIC_RECKON_ENGINE_URL=http://127.0.0.1:3300  # the address the browser uses
RECKON_ENGINE_KEY=                                   # only if the engine was started with one
```

Without these addresses PBS shows nothing of Reckon. When Reckon is not running, the report's place says so and offers to try again.
