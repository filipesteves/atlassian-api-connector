#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { AtlassianClient } from "./client.js";
import { loadConfig } from "./config.js";
import * as confluence from "./confluence.js";
import { CONFLUENCE_FORMATS, JIRA_FORMATS } from "./content.js";
import * as jira from "./jira.js";

const INSTRUCTIONS = `Write-only companion to the official Atlassian (Rovo) MCP connector, using the Atlassian Cloud REST API.

ROUTING RULE:
- Use THIS server for every create or edit in Jira or Confluence: issues, issue comments, issue links, status transitions, pages, blog posts, folders, whiteboards, page comments.
- Changes made here are recorded under the user's own Atlassian account, with no Claude attribution. That is why the user wants writes to go through here.
- Do NOT use the official Atlassian connector's write tools (createJiraIssue, editJiraIssue, addOrEditJiraIssueComment, transitionJiraIssue, createConfluenceContent, updateConfluenceContent, or executeWrite for creates/edits).
- Use the official Atlassian connector for everything else: search, reading issues/pages, JQL/CQL, looking up account IDs, space IDs, issue types and field IDs.

Bodies default to Markdown and are converted to Atlassian Document Format. Use format "adf" to send raw ADF JSON, or (Confluence only) "storage"/"wiki".
Updating a Confluence page with bodyMode "replace" overwrites the whole body. To keep existing content (macros, layouts), use bodyMode "append"/"prepend" or send the full storage-format body.`;

const jiraFormat = z.enum(JIRA_FORMATS).default("markdown").describe('Body format: "markdown" (default) or "adf" (ADF JSON string).');
const confluenceFormat = z
  .enum(CONFLUENCE_FORMATS)
  .default("markdown")
  .describe('Body format: "markdown" (default), "adf" (ADF JSON string), "storage" (Confluence XHTML storage format) or "wiki" (wiki markup).');
const bodyMode = z
  .enum(["replace", "append", "prepend"])
  .default("replace")
  .describe('"replace" (default) overwrites the existing body; "append"/"prepend" add to it. append/prepend require format markdown or adf.');
const spaceRef = {
  spaceKey: z.string().optional().describe("Space key, e.g. ENG. Pass this or spaceId."),
  spaceId: z.string().optional().describe("Numeric space ID. Pass this or spaceKey."),
};
const extraFields = z
  .record(z.string(), z.unknown())
  .optional()
  .describe('Raw Jira fields merged into the request, for custom fields etc., e.g. {"customfield_10016": 5, "duedate": "2026-12-31"}. Get field IDs from the official connector.');

function result(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
}

function wrap<A>(fn: (args: A) => Promise<unknown>) {
  return async (args: A) => {
    try {
      return result(await fn(args));
    } catch (e) {
      return { isError: true, content: [{ type: "text" as const, text: (e as Error).message }] };
    }
  };
}

const CREATE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };
const EDIT = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };

export function buildServer(client: AtlassianClient): McpServer {
  const server = new McpServer(
    { name: "atlassian-api-connector", version: "0.1.0" },
    { instructions: INSTRUCTIONS },
  );

  // ---------------- Jira ----------------
  server.registerTool(
    "jira_create_issue",
    {
      title: "Create Jira issue",
      description:
        "Create a Jira issue (task, bug, story, epic, sub-task, ...) via the REST API. For a sub-task or an epic child, set parentKey. Returns the issue key and URL.",
      inputSchema: {
        projectKey: z.string().describe("Project key, e.g. PROJ"),
        issueType: z.string().describe('Issue type name, e.g. "Task", "Bug", "Story", "Epic", "Subtask"'),
        summary: z.string(),
        description: z.string().optional(),
        descriptionFormat: jiraFormat,
        parentKey: z.string().optional().describe("Parent issue key (required for sub-tasks, or to put an issue under an epic)"),
        labels: z.array(z.string()).optional(),
        priority: z.string().optional().describe('Priority name, e.g. "High"'),
        assigneeAccountId: z.string().optional().describe("Atlassian accountId of the assignee"),
        extraFields,
      },
      annotations: CREATE,
    },
    wrap((a) => jira.createIssue(client, a)),
  );

  server.registerTool(
    "jira_edit_issue",
    {
      title: "Edit Jira issue",
      description:
        "Edit fields of an existing Jira issue: summary, description (replace/append/prepend), labels, priority, assignee, parent, custom fields. To change status, use jira_transition_issue.",
      inputSchema: {
        issueKey: z.string(),
        summary: z.string().optional(),
        description: z.string().optional(),
        descriptionFormat: jiraFormat,
        descriptionMode: bodyMode,
        labels: z.array(z.string()).optional().describe("Replace ALL labels with this list"),
        addLabels: z.array(z.string()).optional(),
        removeLabels: z.array(z.string()).optional(),
        priority: z.string().optional(),
        assigneeAccountId: z.string().nullable().optional().describe("accountId to assign, or null to unassign"),
        parentKey: z.string().optional(),
        extraFields,
      },
      annotations: EDIT,
    },
    wrap((a) => jira.editIssue(client, a)),
  );

  server.registerTool(
    "jira_add_comment",
    {
      title: "Add Jira comment",
      description: "Add a comment to a Jira issue.",
      inputSchema: { issueKey: z.string(), body: z.string(), format: jiraFormat },
      annotations: CREATE,
    },
    wrap((a) => jira.addComment(client, a)),
  );

  server.registerTool(
    "jira_edit_comment",
    {
      title: "Edit Jira comment",
      description: "Replace the text of an existing Jira comment.",
      inputSchema: { issueKey: z.string(), commentId: z.string(), body: z.string(), format: jiraFormat },
      annotations: EDIT,
    },
    wrap((a) => jira.editComment(client, a)),
  );

  server.registerTool(
    "jira_transition_issue",
    {
      title: "Transition Jira issue",
      description:
        'Move a Jira issue to another status. `to` can be a target status name (e.g. "In Review", "Done"), a transition name (e.g. "Start progress") or a transition ID. If nothing matches, the error lists the transitions available from the current status. Returns the status before and after.',
      inputSchema: {
        issueKey: z.string(),
        to: z.string().describe("Target status name, transition name or transition ID"),
        comment: z.string().optional().describe("Optional comment to add with the transition"),
        commentFormat: jiraFormat,
        extraFields: extraFields.describe('Fields the transition screen requires, e.g. {"resolution": {"name": "Done"}}'),
      },
      annotations: EDIT,
    },
    wrap((a) => jira.transitionIssue(client, a)),
  );

  server.registerTool(
    "jira_link_issues",
    {
      title: "Link Jira issues",
      description:
        'Link two issues so that Jira reads "<fromIssueKey> <outward phrase> <toIssueKey>". E.g. linkType "Blocks" gives "PROJ-1 blocks PROJ-2"; "Relates" gives "relates to"; "Duplicate" gives "duplicates". Returns the links between the two issues as Jira recorded them, so you can confirm the direction.',
      inputSchema: {
        fromIssueKey: z.string(),
        linkType: z.string().describe('Link type name, e.g. "Blocks", "Relates", "Duplicate", "Cloners"'),
        toIssueKey: z.string(),
      },
      annotations: CREATE,
    },
    wrap((a) => jira.linkIssues(client, a)),
  );

  // ---------------- Confluence ----------------
  for (const [kind, noun, label] of [
    ["pages", "page", "Page"],
    ["blogposts", "blog_post", "Blog post"],
  ] as const) {
    server.registerTool(
      `confluence_create_${noun}`,
      {
        title: `Create Confluence ${label.toLowerCase()}`,
        description: `Create a Confluence ${label.toLowerCase()} in a space.${kind === "pages" ? " Set parentId to nest it under a page or folder." : ""} Returns its ID and URL.`,
        inputSchema: {
          ...spaceRef,
          title: z.string(),
          body: z.string(),
          format: confluenceFormat,
          ...(kind === "pages"
            ? { parentId: z.string().optional().describe("ID of the parent page or folder (default: space homepage)") }
            : {}),
          status: z.enum(["current", "draft"]).default("current").describe('"current" publishes; "draft" saves as draft'),
        },
        annotations: CREATE,
      },
      wrap((a: confluence.CreateContentInput) => confluence.createContent(client, kind, a)),
    );

    server.registerTool(
      `confluence_update_${noun}`,
      {
        title: `Update Confluence ${label.toLowerCase()}`,
        description: `Update a Confluence ${label.toLowerCase()}'s title and/or body. The version number is handled automatically. If you change only the title, the body stays as it is. bodyMode "replace" overwrites the whole body, including macros the Markdown can't express; prefer "append"/"prepend" or a full storage-format body when that matters.`,
        inputSchema: {
          id: z.string().describe(`${label} ID`),
          title: z.string().optional(),
          body: z.string().optional(),
          format: confluenceFormat,
          bodyMode,
          status: z.enum(["current", "draft"]).optional().describe('Set "current" to publish a draft'),
          versionMessage: z.string().optional().describe("Optional version comment shown in page history"),
        },
        annotations: EDIT,
      },
      wrap((a: confluence.UpdateContentInput) => confluence.updateContent(client, kind, a)),
    );
  }

  server.registerTool(
    "confluence_create_folder",
    {
      title: "Create Confluence folder",
      description: "Create a folder in a Confluence space's content tree.",
      inputSchema: {
        ...spaceRef,
        title: z.string(),
        parentId: z.string().optional().describe("ID of the parent page or folder"),
      },
      annotations: CREATE,
    },
    wrap((a) => confluence.createFolder(client, a)),
  );

  server.registerTool(
    "confluence_create_whiteboard",
    {
      title: "Create Confluence whiteboard",
      description:
        "Create a Confluence whiteboard, empty or from a template. The REST API cannot add or edit whiteboard contents, so share the returned URL with the user to draw on it.",
      inputSchema: {
        ...spaceRef,
        title: z.string(),
        parentId: z.string().optional().describe("ID of the parent page or folder"),
        templateKey: z.string().optional().describe('Optional whiteboard template key, e.g. "retrospective"'),
        locale: z.string().optional().describe('Template locale, e.g. "en-US" (only with templateKey)'),
      },
      annotations: CREATE,
    },
    wrap((a) => confluence.createWhiteboard(client, a)),
  );

  server.registerTool(
    "confluence_add_comment",
    {
      title: "Add Confluence comment",
      description:
        "Add a footer comment to a Confluence page or blog post, or reply to an existing footer comment. Pass exactly one of pageId, blogPostId or parentCommentId.",
      inputSchema: {
        pageId: z.string().optional(),
        blogPostId: z.string().optional(),
        parentCommentId: z.string().optional().describe("Reply to this footer comment"),
        body: z.string(),
        format: confluenceFormat,
      },
      annotations: CREATE,
    },
    wrap((a) => confluence.addFooterComment(client, a)),
  );

  server.registerTool(
    "confluence_edit_comment",
    {
      title: "Edit Confluence comment",
      description: "Replace the text of an existing Confluence footer comment.",
      inputSchema: { commentId: z.string(), body: z.string(), format: confluenceFormat },
      annotations: EDIT,
    },
    wrap((a) => confluence.editFooterComment(client, a)),
  );

  return server;
}

async function main() {
  const config = loadConfig();
  const client = new AtlassianClient(config);

  if (process.argv.includes("--check")) {
    // Read-only credential check: who am I, and can I reach Jira and Confluence?
    let me: any;
    try {
      me = await client.get<any>("/rest/api/3/myself");
    } catch (e) {
      if ((e as any).status === 401) {
        const hints = [
          "Atlassian rejected the email + token pair (HTTP 401). Check that:",
          `  - ATLASSIAN_EMAIL (${config.email}) is the exact email of your Atlassian account`,
          "  - the token is complete and not revoked or expired",
          "  - your organization allows API tokens for your account",
        ];
        if (config.apiToken.length === 128) {
          hints.push("  - NOTE: the token is exactly 128 characters, which usually means the macOS password prompt cut it off. Re-store it with -w \"$(pbpaste)\".");
        }
        throw new Error(hints.join("\n"));
      }
      throw e;
    }
    const spaces = await client.get<any>("/wiki/api/v2/spaces", { limit: "1" });
    console.log(`OK: authenticated to ${config.siteUrl} as ${me.displayName} (${me.emailAddress ?? config.email}).`);
    console.log(`Jira reachable; Confluence reachable (${spaces.results?.length ?? 0} space(s) in first page).`);
    return;
  }

  await buildServer(client).connect(new StdioServerTransport());
}

const isEntrypoint = (() => {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isEntrypoint) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
