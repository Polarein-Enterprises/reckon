/** The short version of docs/NOTION_SETUP.md §1–3, shown next to the connect form. */
export function SetupGuide({ oauthEnabled }: { oauthEnabled: boolean }) {
  return (
    <aside aria-labelledby="notion-guide-h" className="flex flex-col gap-4 text-sm text-ink-2">
      <h2 id="notion-guide-h" className="text-md font-medium text-ink">
        Before you start
      </h2>
      {oauthEnabled ? (
        <p>With Connect with Notion, Notion asks which pages to share. Pick the database and skip these steps.</p>
      ) : null}
      <div className="flex flex-col gap-2">
        <h3 className="font-medium text-ink">Create an integration</h3>
        <ol className="flex list-decimal flex-col gap-1.5 pl-5 marker:text-ink-3">
          <li>In Notion, open Settings, then Connections, then Develop or manage integrations.</li>
          <li>Create a new integration named Reckon. Type: Internal.</li>
          <li>Under Capabilities, tick Read content. Tick Update content only if you want write-back.</li>
          <li>Copy the Internal Integration Secret. It starts with ntn_ or secret_.</li>
        </ol>
      </div>
      <div className="flex flex-col gap-2">
        <h3 className="font-medium text-ink">Share the database with it</h3>
        <ol className="flex list-decimal flex-col gap-1.5 pl-5 marker:text-ink-3">
          <li>Open the task database itself, not a page that links to it.</li>
          <li>Click ••• at the top right, then Connections, then add Reckon.</li>
          <li>Copy the link: Share, then Copy link.</li>
        </ol>
      </div>
      <p className="text-ink-3">You need to be a Notion workspace admin. It takes about ten minutes the first time.</p>
    </aside>
  );
}
