# atlassian-api-connector

[![CI](https://github.com/filipesteves/atlassian-api-connector/actions/workflows/ci.yml/badge.svg)](https://github.com/filipesteves/atlassian-api-connector/actions/workflows/ci.yml)

A small local MCP server for **creating and editing** Jira and Confluence Cloud content through the Atlassian REST API.
It runs next to the official Atlassian (Rovo) connector. The official connector does search and reads. This one does writes.
Changes made through the REST API are recorded under your own account, without the "Claude with …" attribution the official connector adds.

The server sends Claude a routing instruction ("writes here, reads there"). To make the split reliable, also block the
official connector's write tools (see [Enforcing the split](#enforcing-the-split)).

## Tools

| Tool | What it does |
|---|---|
| `jira_create_issue` | Create a task/bug/story/epic/sub-task (`parentKey` for sub-tasks and epic children), with labels, priority, assignee and custom fields (`extraFields`) |
| `jira_edit_issue` | Edit summary, description (replace/append/prepend), labels (set or add/remove), priority, assignee (or unassign), parent and custom fields. Status changes use `jira_transition_issue` |
| `jira_add_comment` / `jira_edit_comment` | Add or replace issue comments |
| `jira_transition_issue` | Move an issue to another status, by target status name, transition name or ID, optionally with a comment and fields the transition screen requires. It reports the status before and after |
| `jira_link_issues` | `fromIssueKey <outward phrase> toIssueKey`, e.g. "PROJ-1 blocks PROJ-2". It reports back the link as Jira recorded it |
| `confluence_create_page` / `confluence_update_page` | Create a page (optionally under a parent page or folder, or as a draft), and update its title or body (replace/append/prepend). The version number is handled automatically |
| `confluence_create_blog_post` / `confluence_update_blog_post` | Same, for blog posts |
| `confluence_create_folder` | Create a folder in a space's content tree |
| `confluence_create_whiteboard` | Create a whiteboard, empty or from a template. **The REST API cannot edit whiteboard contents** |
| `confluence_add_comment` / `confluence_edit_comment` | Add or replace footer comments (or reply to one) on pages and blog posts |

Bodies are **Markdown by default**, converted to Atlassian Document Format with [marklassian](https://github.com/jamsinclair/marklassian).
You can also pass raw ADF (`format: "adf"`), or for Confluence `storage` (XHTML) or `wiki` markup.

Not included on purpose: deletes, attachments, moving pages, and inline (highlight) comments.

## Setup

Requires Node 20+.

```sh
npm install
npm run build
npm test          # offline tests with a stubbed fetch
```

### 1. Store your API token

**macOS:** keep it in the Keychain. Copy the token to your clipboard, then run this in your own terminal. Only the literal `$(pbpaste)` goes into your shell history, never the token:

```sh
security add-generic-password -U -s atlassian-api-connector -a YOUR_ATLASSIAN_EMAIL -w "$(pbpaste)"
```

Don't use the interactive prompt (`-w` with no value). It silently cuts input off at 128 characters, and Atlassian tokens are longer than that.
**Other systems, or if you prefer:** set `ATLASSIAN_API_TOKEN` in the server's environment instead. If both exist, the env var wins.

Create a regular (unscoped) API token at <https://id.atlassian.com/manage-profile/security/api-tokens>. Scoped tokens only work through the `api.atlassian.com` gateway, which this connector doesn't use.

### 2. Check the credentials (read-only)

```sh
ATLASSIAN_SITE_URL=https://your-site.atlassian.net ATLASSIAN_EMAIL=YOUR_ATLASSIAN_EMAIL node dist/index.js --check
```

### 3a. Claude Code

```sh
claude mcp add atlassian-api --scope user \
  -e ATLASSIAN_SITE_URL=https://your-site.atlassian.net \
  -e ATLASSIAN_EMAIL=YOUR_ATLASSIAN_EMAIL \
  -- node /path/to/atlassian-api-connector/dist/index.js
```

### 3b. Claude Desktop

Add this to `claude_desktop_config.json` (on macOS: `~/Library/Application Support/Claude/`), then restart Claude Desktop.
Use an absolute path to `node` (find it with `which node`), because Desktop doesn't use your shell's `PATH`:

```json
{
  "mcpServers": {
    "atlassian-api": {
      "command": "/path/to/node",
      "args": ["/path/to/atlassian-api-connector/dist/index.js"],
      "env": {
        "ATLASSIAN_SITE_URL": "https://your-site.atlassian.net",
        "ATLASSIAN_EMAIL": "YOUR_ATLASSIAN_EMAIL"
      }
    }
  }
}
```

## Enforcing the split

**Claude Code**: deny the official connector's write tools in `~/.claude/settings.json`.
The prefix shown is for the claude.ai Atlassian connector. If you installed Atlassian as a Claude Code plugin instead, check the exact tool names with `/mcp`.

```json
{
  "permissions": {
    "deny": [
      "mcp__claude_ai_Atlassian__createJiraIssue",
      "mcp__claude_ai_Atlassian__editJiraIssue",
      "mcp__claude_ai_Atlassian__addOrEditJiraIssueComment",
      "mcp__claude_ai_Atlassian__createConfluenceContent",
      "mcp__claude_ai_Atlassian__updateConfluenceContent",
      "mcp__claude_ai_Atlassian__transitionJiraIssue"
    ]
  }
}
```

`mcp__claude_ai_Atlassian__executeWrite` is the official connector's generic write tool. Deny it too if you want *no* writes
through the official connector. Note that this also blocks writes this connector doesn't cover (e.g. worklogs, JSM, Goals).

**Claude Desktop**: open the Atlassian plugin → **Permissions** tab and set these to **Blocked**: Create Jira issue, Edit Jira issue, Add or edit Jira issue comment, Transition Jira issue, Create Confluence content, Update Confluence content. Leave the read tools allowed.

## License

[MIT](LICENSE)
