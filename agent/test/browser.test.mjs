import assert from "node:assert/strict";
import { test } from "node:test";
import { BROWSER_TOOL_NAMES, BrowserBridge, browserTools } from "../src/browser.ts";

/** A bridge whose outgoing records are collected; replies are driven by the test. */
function fixture() {
	const sent = [];
	const bridge = new BrowserBridge((record) => sent.push(record));
	return { bridge, sent };
}

test("request sends one browser_request record and resolves with the reply data", async () => {
	const { bridge, sent } = fixture();
	const pending = bridge.request("open", { url: "http://127.0.0.1:5173", viewport: "mobile" });
	assert.equal(sent.length, 1);
	assert.deepEqual(sent[0], { type: "browser_request", id: 1, action: "open", params: { url: "http://127.0.0.1:5173", viewport: "mobile" } });
	assert.equal(bridge.inFlight, 1);
	bridge.reply(1, true, { ok: true, title: "App", viewport: "mobile", width: 390, height: 844 });
	assert.deepEqual(await pending, { ok: true, title: "App", viewport: "mobile", width: 390, height: 844 });
	assert.equal(bridge.inFlight, 0);
});

test("ids increase and replies settle only their own request", async () => {
	const { bridge, sent } = fixture();
	const first = bridge.request("wait", { selector: "#a" });
	const second = bridge.request("wait", { selector: "#b" });
	assert.deepEqual(sent.map((r) => r.id), [1, 2]);
	bridge.reply(2, true, { ok: true, selector: "#b" });
	assert.deepEqual(await second, { ok: true, selector: "#b" });
	assert.equal(bridge.inFlight, 1);
	bridge.reply(1, true, { ok: true, selector: "#a" });
	assert.deepEqual(await first, { ok: true, selector: "#a" });
	assert.equal(bridge.inFlight, 0);
});

test("a failed reply rejects with the app's error text", async () => {
	const { bridge } = fixture();
	const pending = bridge.request("click", { selector: "#go" });
	bridge.reply(1, false, undefined, "Selector not found: #go");
	await assert.rejects(pending, { name: "Error", message: "Selector not found: #go" });
	assert.equal(bridge.inFlight, 0);
});

test("a failed reply without a message still rejects", async () => {
	const { bridge } = fixture();
	const pending = bridge.request("screenshot", {});
	bridge.reply(1, false);
	await assert.rejects(pending, { message: "Browser action failed" });
});

test("replies for unknown or already settled ids are ignored", async () => {
	const { bridge } = fixture();
	bridge.reply(99, true, { ok: true });
	const pending = bridge.request("console", {});
	bridge.reply(1, true, { ok: true, entries: [] });
	bridge.reply(1, false, undefined, "late");
	assert.deepEqual(await pending, { ok: true, entries: [] });
});

test("a request times out when the app never answers", async () => {
	const { bridge } = fixture();
	await assert.rejects(bridge.request("wait", { selector: "#never" }, 20), /Browser action "wait" timed out after 0s/);
	assert.equal(bridge.inFlight, 0);
});

test("a reply arriving after the timeout is a no-op", async () => {
	const { bridge } = fixture();
	await assert.rejects(bridge.request("wait", {}, 20), /timed out/);
	bridge.reply(1, true, { ok: true });
	assert.equal(bridge.inFlight, 0);
});

test("a throwing send rejects the request instead of leaving it pending", async () => {
	const bridge = new BrowserBridge(() => {
		throw new Error("channel closed");
	});
	await assert.rejects(bridge.request("open", { url: "http://127.0.0.1" }), { message: "channel closed" });
	assert.equal(bridge.inFlight, 0);
});

test("cancelAll rejects everything in flight with the reason and clears the map", async () => {
	const { bridge } = fixture();
	const a = bridge.request("click", { selector: "#a" });
	const b = bridge.request("screenshot", {});
	bridge.cancelAll("Browser tool disabled");
	await assert.rejects(a, { message: "Browser tool disabled" });
	await assert.rejects(b, { message: "Browser tool disabled" });
	assert.equal(bridge.inFlight, 0);
	// Late replies after a cancel are dropped.
	bridge.reply(1, true, { ok: true });
});

test("browserTools exposes exactly the gated names, each with a schema and execute", async () => {
	const { bridge } = fixture();
	const tools = browserTools(bridge);
	assert.deepEqual(tools.map((t) => t.name).sort(), [...BROWSER_TOOL_NAMES].sort());
	assert.equal(new Set(tools.map((t) => t.name)).size, tools.length);
	for (const t of tools) {
		assert.ok(t.description.length > 20, `${t.name} needs a description`);
		assert.ok(t.label, `${t.name} needs a label`);
		assert.equal(t.parameters?.type, "object", `${t.name} needs an object schema`);
		assert.equal(typeof t.execute, "function");
	}
});

test("browser_open reports the viewport and the console error count", async () => {
	const { bridge, sent } = fixture();
	const open = browserTools(bridge).find((t) => t.name === "browser_open");
	const pending = open.execute("call-1", { url: "http://127.0.0.1:3000" });
	assert.deepEqual(sent[0].params, { url: "http://127.0.0.1:3000", viewport: undefined });
	bridge.reply(1, true, { ok: true, url: "http://127.0.0.1:3000/", title: "Home", viewport: "mobile", width: 390, height: 844, consoleErrors: 2 });
	const result = await pending;
	assert.match(result.content[0].text, /Opened http:\/\/127\.0\.0\.1:3000\/\nTitle: Home\nViewport: mobile \(390x844\)\nNote: 2 console error/);
});

test("browser_screenshot returns the saved path as text and the PNG as an image block", async () => {
	const { bridge } = fixture();
	const shot = browserTools(bridge).find((t) => t.name === "browser_screenshot");
	const pending = shot.execute("call-2", {});
	bridge.reply(1, true, { ok: true, path: "/w/.andropi/browser/screenshot-1.png", url: "http://127.0.0.1:3000/", width: 390, height: 844, bytes: 2048, base64: "aGVsbG8=" });
	const result = await pending;
	assert.match(result.content[0].text, /Screenshot saved to \/w\/\.andropi\/browser\/screenshot-1\.png \(390x844, 2 KB\) of http:\/\/127\.0\.0\.1:3000\/\./);
	assert.deepEqual(result.content[1], { type: "image", data: "aGVsbG8=", mimeType: "image/png" });
	assert.equal(result.details.screenshotPath, "/w/.andropi/browser/screenshot-1.png");
});

test("browser_click surfaces a selector miss as a tool error", async () => {
	const { bridge } = fixture();
	const click = browserTools(bridge).find((t) => t.name === "browser_click");
	const pending = click.execute("call-3", { selector: "#missing" });
	bridge.reply(1, false, undefined, "Selector not found: #missing");
	await assert.rejects(pending, { message: "Selector not found: #missing" });
});

test("browser_console formats levels and counts errors", async () => {
	const { bridge } = fixture();
	const con = browserTools(bridge).find((t) => t.name === "browser_console");
	const pending = con.execute("call-4", {});
	bridge.reply(1, true, { ok: true, entries: [{ level: "log", message: "ready" }, { level: "warning", message: "slow" }, { level: "error", message: "boom" }] });
	const result = await pending;
	assert.equal(result.content[0].text, "· [log] ready\n! [warning] slow\n✗ [error] boom\n\n1 error(s)");
});

test("browser_console says so when nothing was captured", async () => {
	const { bridge } = fixture();
	const con = browserTools(bridge).find((t) => t.name === "browser_console");
	const pending = con.execute("call-5", {});
	bridge.reply(1, true, { ok: true, entries: [] });
	assert.equal((await pending).content[0].text, "No console output captured since the page was opened.");
});

test("browser_wait clamps the timeout and the bridge allows for it", async () => {
	const { bridge, sent } = fixture();
	const wait = browserTools(bridge).find((t) => t.name === "browser_wait");
	const pending = wait.execute("call-6", { selector: "#ready", timeout: 999_999 });
	assert.deepEqual(sent[0].params, { selector: "#ready", timeout: 30_000 });
	bridge.reply(1, true, { ok: true, selector: "#ready", waitedMs: 120 });
	assert.equal((await pending).content[0].text, "Found #ready after 120ms");
});
