import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { createOpenRouterCatalog } from "../src/openrouter_catalog.ts";

async function fixture(t) {
	const dir = mkdtempSync(join(tmpdir(), "andropi-openrouter-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const options = { modelsPath: join(dir, "models.json"), authPath: join(dir, "auth.json") };
	const makeRuntime = async () => {
		const runtime = await ModelRuntime.create(options);
		await runtime.setRuntimeApiKey("openrouter", "test-openrouter-key");
		return runtime;
	};
	const runtime = await makeRuntime();
	const model = { ...runtime.getModels("openrouter")[0], id: "test/new-model:free", name: "New model" };
	let fail = false;
	const fetch = t.mock.method(globalThis, "fetch", async (input, init) => {
		const url = new URL(input);
		const headers = new Headers(init?.headers);
		if (url.origin === "https://pi.dev" && url.pathname === "/api/models/providers/openrouter") {
			assert.equal(headers.has("authorization"), false);
			if (fail) return new Response("Unavailable", { status: 403 });
			return Response.json([model], { headers: { "last-modified": new Date(Date.now() + 86_400_000).toUTCString() } });
		}
		assert.equal(url.href, "https://openrouter.ai/api/v1/models/user");
		assert.equal(headers.get("authorization"), "Bearer test-openrouter-key");
		return Response.json({ data: [{ id: model.id, top_provider: { context_length: 32_768, max_completion_tokens: 1024 } }] });
	});
	return { runtime, makeRuntime, fetch, model, failNext: (value) => { fail = value; } };
}

test("OpenRouter refresh adds a new model and preserves the account's limits and offline catalog", async (t) => {
	const { runtime, makeRuntime, fetch, model } = await fixture(t);
	const catalog = createOpenRouterCatalog(runtime);
	assert.ok((await runtime.getAvailable("openrouter")).length > 0);
	assert.equal(runtime.getModel("openrouter", model.id), undefined);
	assert.equal(fetch.mock.callCount(), 0);

	await Promise.all([catalog.refresh(), catalog.refresh()]);
	assert.equal(fetch.mock.callCount(), 2, "Concurrent refreshes share a request");
	const available = await runtime.getAvailable("openrouter");
	assert.deepEqual(available.map((m) => m.id), [model.id]);
	assert.equal(available[0].contextWindow, 32_768);
	assert.equal(runtime.getModel("openrouter", model.id)?.maxTokens, 1024);
	await catalog.refresh();
	assert.equal(fetch.mock.callCount(), 2, "Reopening the picker uses the fresh cache");
	await catalog.refresh(true);
	assert.equal(fetch.mock.callCount(), 4, "Explicit refresh bypasses the freshness window");
	const restarted = await makeRuntime();
	assert.equal(restarted.getModel("openrouter", model.id)?.name, model.name);
	assert.equal(fetch.mock.callCount(), 4, "Restart restores the previously fetched catalog offline");
});

test("a failed refresh keeps the last good models and does not prevent retry", async (t) => {
	const { runtime, fetch, model, failNext } = await fixture(t);
	const catalog = createOpenRouterCatalog(runtime);
	await catalog.refresh();
	failNext(true);
	await assert.rejects(catalog.refresh(true), /Could not refresh OpenRouter models/);
	assert.equal(runtime.getModel("openrouter", model.id)?.name, model.name);
	failNext(false);
	catalog.reset();
	await catalog.refresh();
	assert.equal(fetch.mock.callCount(), 5);
});
