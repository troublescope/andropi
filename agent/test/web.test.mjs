import assert from "node:assert/strict";
import { test } from "node:test";
import { webFetch, webTools } from "../src/web.ts";

const api = "https://api.firecrawl.dev/v2/scrape";
const pageUrl = "https://www.example.com/docs";
const firecrawl = "test-firecrawl-key";

const directResponse = () => new Response("<html><head><title>Direct</title></head><body><h1>Docs</h1></body></html>", {
	headers: { "Content-Type": "text/html" },
});

test("web_fetch sends eligible pages to Firecrawl v2 and pages the Markdown", async (t) => {
	const markdown = `# Docs\n\n${"Read this. ".repeat(150)}`;
	const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({
		success: true,
		data: { markdown, metadata: { title: "Docs", url: `${pageUrl}/intro`, statusCode: 200 } },
	}));
	const tool = webTools(() => ({ firecrawl })).find((tool) => tool.name === "web_fetch");
	const { content } = await tool.execute("fetch-test", { url: `${pageUrl}#section`, offset: 8, maxChars: 1000 });
	assert.match(content[0].text, /HTTP 200; Firecrawl/);
	assert.match(content[0].text, /continue with offset 1008/);
	assert.match(content[0].text, /Title: Docs/);
	assert.ok(content[0].text.startsWith(`URL: ${pageUrl}/intro `));
	assert.ok(content[0].text.endsWith(`\n\n${markdown.slice(8, 1008)}`));
	assert.equal(fetch.mock.callCount(), 1);
	const [url, request] = fetch.mock.calls[0].arguments;
	assert.equal(url, api);
	assert.equal(request.method, "POST");
	assert.equal(request.redirect, "error");
	assert.equal(request.headers.Authorization, `Bearer ${firecrawl}`);
	assert.equal(request.headers["Content-Type"], "application/json");
	assert.equal(JSON.parse(request.body).url, pageUrl);
	assert.deepEqual(JSON.parse(request.body).formats, ["markdown"]);
});

test("web_fetch without a key still reads HTML directly", async (t) => {
	const fetch = t.mock.method(globalThis, "fetch", async () => directResponse());
	const page = await webFetch("www.example.com/docs");
	assert.deepEqual([page.backend, page.title, page.text], ["Direct", "Direct", "# Docs"]);
	assert.deepEqual(fetch.mock.calls.map((call) => call.arguments[0]), [pageUrl]);
});

test("web_fetch keeps local addresses, queries and common raw files out of Firecrawl", async (t) => {
	const urls = [
		"http://localhost/docs", "http://127.0.0.1/docs", "http://[::1]/docs", "http://dev.local./docs",
		"https://www.example.com:8443/docs", `${pageUrl}?token=test`, `${pageUrl}/config.json`,
		"https://raw.githubusercontent.com/owner/repo/main/LICENSE",
	];
	const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ raw: true }));
	for (const url of urls) {
		const page = await webFetch(url, { firecrawl });
		assert.deepEqual([page.backend, page.text], ["Direct", '{"raw":true}']);
	}
	assert.deepEqual(fetch.mock.calls.map((call) => call.arguments[0]), urls);
	for (const call of fetch.mock.calls) assert.equal(new Headers(call.arguments[1].headers).has("authorization"), false);
});

for (const [failure, respond] of [
	["rate limiting", () => new Response("Too many requests", { status: 429 })],
	["an unsuccessful scrape", () => Response.json({ success: false })],
	["empty Markdown", () => Response.json({ success: true, data: { markdown: " " } })],
	["invalid JSON", () => new Response("not JSON")],
	["a network error", () => { throw new TypeError("fetch failed"); }],
]) {
	test(`web_fetch falls back to direct fetch after ${failure}`, async (t) => {
		const fetch = t.mock.method(globalThis, "fetch", async (url) => url === api ? respond() : directResponse());
		const page = await webFetch(pageUrl, { firecrawl });
		assert.equal(page.backend, "Direct (Firecrawl unavailable)");
		assert.equal(page.text, "# Docs");
		assert.deepEqual(fetch.mock.calls.map((call) => call.arguments[0]), [api, pageUrl]);
		assert.equal(new Headers(fetch.mock.calls[1].arguments[1].headers).has("authorization"), false);
	});
}

test("cancelling the tool cancels Firecrawl without fetching directly", async (t) => {
	const controller = new AbortController();
	const fetch = t.mock.method(globalThis, "fetch", async (_url, request) => {
		controller.abort();
		request.signal.throwIfAborted();
	});
	await assert.rejects(webFetch(pageUrl, { firecrawl, signal: controller.signal }), { name: "AbortError" });
	assert.equal(fetch.mock.callCount(), 1);
});

test("web_fetch rejects non-HTTP URLs and URL credentials before making requests", async (t) => {
	const fetch = t.mock.method(globalThis, "fetch", async () => directResponse());
	await assert.rejects(webFetch("file:///tmp/example", { firecrawl }), /Only HTTP/);
	await assert.rejects(webFetch("https://user:test@www.example.com/docs", { firecrawl }), /credentials/);
	assert.equal(fetch.mock.callCount(), 0);
});
