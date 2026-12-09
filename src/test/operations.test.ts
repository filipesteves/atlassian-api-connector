import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AtlassianClient } from "../client.js";
import * as confluence from "../confluence.js";
import { buildServer } from "../index.js";
import * as jira from "../jira.js";

type Call = { method: string; url: URL; body: any };
type Responder = (call: Call) => { status?: number; body?: unknown };

let calls: Call[] = [];
let responder: Responder;
const realFetch = globalThis.fetch;

beforeEach(() => {
  calls = [];
  responder = () => ({ status: 200, body: {} });
  globalThis.fetch = (async (input: any, init: any) => {
    const call: Call = {
      method: init?.method ?? "GET",
      url: new URL(String(input)),
      body: init?.body ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const r = responder(call);
    const status = r.status ?? 200;
    const text = r.body === undefined ? "" : JSON.stringify(r.body);
    return new Response(status === 204 ? null : text, { status });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const client = new AtlassianClient({
  siteUrl: "https://example.atlassian.net",
  email: "me@example.com",
  apiToken: "tok",
});

describe("client", () => {
  it("sends basic auth and surfaces Jira error messages", async () => {
    responder = () => ({ status: 400, body: { errorMessages: [], errors: { summary: "Field required" } } });
    await assert.rejects(jira.createIssue(client, { projectKey: "P", issueType: "Task", summary: "" }), /HTTP 400: summary: Field required/);
    const auth = Buffer.from("me@example.com:tok").toString("base64");
    assert.equal(calls.length, 1);
    // headers aren't captured by the stub; validate the derived header directly
    assert.equal((client as any).authHeader, `Basic ${auth}`);
  });
});

describe("jira", () => {
  it("creates an issue with ADF description and extra fields", async () => {
    responder = () => ({ status: 201, body: { id: "10001", key: "PROJ-7" } });
    const res = await jira.createIssue(client, {
      projectKey: "PROJ",
      issueType: "Subtask",
      summary: "Do it",
      description: "Hello **world**",
      parentKey: "PROJ-1",
      labels: ["a"],
      extraFields: { customfield_10016: 3 },
    });
    assert.deepEqual(res, { key: "PROJ-7", id: "10001", url: "https://example.atlassian.net/browse/PROJ-7" });
    const { method, url, body } = calls[0];
    assert.equal(method, "POST");
    assert.equal(url.pathname, "/rest/api/3/issue");
    assert.deepEqual(body.fields.project, { key: "PROJ" });
    assert.deepEqual(body.fields.parent, { key: "PROJ-1" });
    assert.equal(body.fields.customfield_10016, 3);
    assert.equal(body.fields.description.type, "doc");
    assert.equal(body.fields.description.content[0].content[1].marks[0].type, "strong");
  });

  it("appends to an existing description", async () => {
    const existing = { version: 1, type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "old" }] }] };
    responder = (c) => (c.method === "GET" ? { body: { fields: { description: existing } } } : { status: 204 });
    await jira.editIssue(client, { issueKey: "PROJ-7", description: "new", descriptionMode: "append" });
    assert.equal(calls[0].url.searchParams.get("fields"), "description");
    const desc = calls[1].body.fields.description;
    assert.deepEqual(desc.content.map((n: any) => n.content[0].text), ["old", "new"]);
  });

  it("uses update ops for add/remove labels and allows unassigning", async () => {
    responder = () => ({ status: 204 });
    const res = await jira.editIssue(client, { issueKey: "P-1", addLabels: ["x"], removeLabels: ["y"], assigneeAccountId: null });
    assert.deepEqual(calls[0].body.update.labels, [{ add: "x" }, { remove: "y" }]);
    assert.equal(calls[0].body.fields.assignee, null);
    assert.deepEqual(res.changedFields.sort(), ["assignee", "labels"]);
  });

  it("rejects conflicting label options and empty edits", async () => {
    await assert.rejects(jira.editIssue(client, { issueKey: "P-1", labels: ["a"], addLabels: ["b"] }), /not both/);
    await assert.rejects(jira.editIssue(client, { issueKey: "P-1" }), /Nothing to change/);
    assert.equal(calls.length, 0);
  });

  it("links issues from the source issue's perspective and reports Jira's reading", async () => {
    responder = (c) =>
      c.method === "PUT"
        ? { status: 204 }
        : { body: { fields: { issuelinks: [{ type: { name: "Blocks", outward: "blocks", inward: "is blocked by" }, outwardIssue: { key: "P-2" } }] } } };
    const res = await jira.linkIssues(client, { fromIssueKey: "P-1", linkType: "Blocks", toIssueKey: "P-2" });
    assert.deepEqual(calls[0].body.update.issuelinks[0].add, { type: { name: "Blocks" }, outwardIssue: { key: "P-2" } });
    assert.deepEqual(res.linksBetweenTheseIssues, ["P-1 blocks P-2"]);
  });

  it("transitions by target status name and reports before/after", async () => {
    let status = "In Progress";
    responder = (c) => {
      if (c.url.pathname.endsWith("/transitions") && c.method === "GET")
        return { body: { transitions: [{ id: "11", name: "Back to do", to: { name: "To Do" } }, { id: "31", name: "Finish", to: { name: "Done" } }] } };
      if (c.url.pathname.endsWith("/transitions")) { status = "Done"; return { status: 204 }; }
      return { body: { fields: { status: { name: status } } } };
    };
    const res = await jira.transitionIssue(client, { issueKey: "P-1", to: "done", comment: "closing" });
    const post = calls.find((c) => c.method === "POST")!;
    assert.deepEqual(post.body.transition, { id: "31" });
    assert.equal(post.body.update.comment[0].add.body.type, "doc");
    assert.deepEqual(res, { key: "P-1", transition: "Finish", fromStatus: "In Progress", toStatus: "Done", url: "https://example.atlassian.net/browse/P-1" });
  });

  it("lists available transitions when none match", async () => {
    responder = (c) =>
      c.url.pathname.endsWith("/transitions")
        ? { body: { transitions: [{ id: "11", name: "Back to do", to: { name: "To Do" } }] } }
        : { body: { fields: { status: { name: "In Progress" } } } };
    await assert.rejects(jira.transitionIssue(client, { issueKey: "P-1", to: "Blocked" }), /Available: "Back to do" → To Do \(id 11\)/);
    assert.equal(calls.filter((c) => c.method === "POST").length, 0);
  });

  it("adds a comment as ADF", async () => {
    responder = () => ({ status: 201, body: { id: "555" } });
    const res = await jira.addComment(client, { issueKey: "P-1", body: "hi" });
    assert.equal(calls[0].url.pathname, "/rest/api/3/issue/P-1/comment");
    assert.equal(calls[0].body.body.type, "doc");
    assert.equal(res.url, "https://example.atlassian.net/browse/P-1?focusedCommentId=555");
  });
});

describe("confluence", () => {
  it("resolves a space key and creates a page from markdown", async () => {
    responder = (c) =>
      c.url.pathname.endsWith("/spaces")
        ? { body: { results: [{ id: "98765" }] } }
        : { body: { id: "123", title: "T", status: "current", version: { number: 1 }, _links: { webui: "/spaces/ENG/pages/123/T", base: "https://example.atlassian.net/wiki" } } };
    const res = await confluence.createContent(client, "pages", { spaceKey: "ENG", title: "T", body: "# Hi", parentId: "42" });
    assert.equal(calls[0].url.searchParams.get("keys"), "ENG");
    const { body } = calls[1];
    assert.equal(calls[1].url.pathname, "/wiki/api/v2/pages");
    assert.equal(body.spaceId, "98765");
    assert.equal(body.parentId, "42");
    assert.equal(body.body.representation, "atlas_doc_format");
    assert.equal(JSON.parse(body.body.value).content[0].type, "heading");
    assert.equal(res.url, "https://example.atlassian.net/wiki/spaces/ENG/pages/123/T");
  });

  it("title-only update resends the storage body and bumps the version", async () => {
    responder = (c) =>
      c.method === "GET"
        ? { body: { id: "123", title: "Old", status: "current", version: { number: 4 }, body: { storage: { value: "<p>keep</p>" } } } }
        : { body: { id: "123", title: "New", status: "current", version: { number: 5 } } };
    await confluence.updateContent(client, "pages", { id: "123", title: "New" });
    assert.equal(calls[0].url.searchParams.get("body-format"), "storage");
    assert.deepEqual(calls[1].body, {
      id: "123",
      status: "current",
      title: "New",
      body: { representation: "storage", value: "<p>keep</p>" },
      version: { number: 5 },
    });
  });

  it("appends markdown to an existing ADF body", async () => {
    const existing = { version: 1, type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "old" }] }] };
    responder = (c) =>
      c.method === "GET"
        ? { body: { id: "9", title: "B", status: "current", version: { number: 1 }, body: { atlas_doc_format: { value: JSON.stringify(existing) } } } }
        : { body: { id: "9", version: { number: 2 } } };
    await confluence.updateContent(client, "blogposts", { id: "9", body: "new", bodyMode: "append", versionMessage: "via API" });
    assert.equal(calls[0].url.pathname, "/wiki/api/v2/blogposts/9");
    assert.equal(calls[0].url.searchParams.get("body-format"), "atlas_doc_format");
    const merged = JSON.parse(calls[1].body.body.value);
    assert.deepEqual(merged.content.map((n: any) => n.content[0].text), ["old", "new"]);
    assert.deepEqual(calls[1].body.version, { number: 2, message: "via API" });
  });

  it("refuses append with storage format", async () => {
    await assert.rejects(confluence.updateContent(client, "pages", { id: "1", body: "<p/>", format: "storage", bodyMode: "append" }), /only works/);
  });

  it("validates comment targets and bumps comment version on edit", async () => {
    await assert.rejects(confluence.addFooterComment(client, { pageId: "1", blogPostId: "2", body: "x" }), /exactly one/);
    responder = (c) => (c.method === "GET" ? { body: { id: "77", version: { number: 2 } } } : { body: { id: "77", version: { number: 3 } } });
    await confluence.editFooterComment(client, { commentId: "77", body: "fixed" });
    assert.deepEqual(calls[1].body.version, { number: 3 });
  });

  it("creates a whiteboard with a template", async () => {
    responder = () => ({ body: { id: "w1", title: "Retro", _links: { webui: "/spaces/ENG/whiteboard/w1" } } });
    const res = await confluence.createWhiteboard(client, { spaceId: "5", title: "Retro", templateKey: "retrospective" });
    assert.deepEqual(calls[0].body, { spaceId: "5", title: "Retro", templateKey: "retrospective" });
    assert.equal(res.url, "https://example.atlassian.net/wiki/spaces/ENG/whiteboard/w1");
  });
});

describe("mcp server", () => {
  it("exposes the expected tools and applies schema defaults", async () => {
    const server = buildServer(client);
    const [a, b] = InMemoryTransport.createLinkedPair();
    const mcp = new Client({ name: "test", version: "0" });
    await Promise.all([server.connect(a), mcp.connect(b)]);

    assert.match(mcp.getInstructions() ?? "", /ROUTING RULE/);
    const names = (await mcp.listTools()).tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      "confluence_add_comment",
      "confluence_create_blog_post",
      "confluence_create_folder",
      "confluence_create_page",
      "confluence_create_whiteboard",
      "confluence_edit_comment",
      "confluence_update_blog_post",
      "confluence_update_page",
      "jira_add_comment",
      "jira_create_issue",
      "jira_edit_comment",
      "jira_edit_issue",
      "jira_link_issues",
      "jira_transition_issue",
    ]);

    responder = () => ({ status: 201, body: { id: "1", key: "P-1" } });
    const ok: any = await mcp.callTool({ name: "jira_create_issue", arguments: { projectKey: "P", issueType: "Task", summary: "s", description: "d" } });
    assert.equal(ok.isError, undefined);
    assert.equal(JSON.parse(ok.content[0].text).key, "P-1");
    assert.equal(calls[0].body.fields.description.type, "doc"); // markdown default applied

    responder = () => ({ status: 404, body: { errorMessages: ["Issue does not exist"] } });
    const bad: any = await mcp.callTool({ name: "jira_add_comment", arguments: { issueKey: "NOPE-1", body: "x" } });
    assert.equal(bad.isError, true);
    assert.match(bad.content[0].text, /HTTP 404: Issue does not exist/);

    await mcp.close();
  });
});
