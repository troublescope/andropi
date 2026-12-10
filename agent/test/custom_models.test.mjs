import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { CustomModels } from "../src/custom_models.ts";

async function fixture(t, respond) {
	const dir = mkdtempSync(join(tmpdir(), "andropi-models-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const requests = [];
	const server = createServer(async (req, res) => {
		let body = "";
		for await (const chunk of req) body += chunk;
		requests.push({ url: req.url, method: req.method, headers: req.headers, body });
		respond(req, res);
	});
	server.listen(0, "127.0.0.1");
	t.after(() => new Promise((resolve) => server.close(resolve)));
	await once(server, "listening");
	const custom = new CustomModels(dir);
	const runtime = await ModelRuntime.create({ modelsPath: custom.file, authPath: join(dir, "auth.json"), refreshOnCreate: false });
	const resolveKey = async (id) => (await runtime.getAuth(id))?.auth.apiKey;
	return { custom, runtime, resolveKey, requests, root: `http://127.0.0.1:${server.address().port}` };
}

async function chat(runtime, provider, id) {
	await runtime.refresh({ allowNetwork: false, providers: [provider] });
	const [model] = await runtime.getAvailable(provider);
	assert.equal(model?.id, id);
	const message = await runtime.streamSimple(model, {
		messages: [{ role: "user", content: "Hello", timestamp: 1 }],
	}).result();
	assert.equal(message.stopReason, "stop", message.errorMessage);
	assert.equal(message.content[0]?.text, "Hello from the gateway.");
}

function json(res, data) {
	res.writeHead(200, { "content-type": "application/json" });
	res.end(JSON.stringify(data));
}

function eventStream(res, body) {
	res.writeHead(200, { "content-type": "text/event-stream" });
	res.end(body);
}

test("OpenAI Chat Completions discovers and streams through a custom gateway", { timeout: 10_000 }, async (t) => {
	const id = "local-coder";
	const { custom, runtime, resolveKey, requests, root } = await fixture(t, (req, res) => {
		if (req.method === "GET") return json(res, { data: [{ id }] });
		const chunk = {
			id: "chatcmpl-test",
			object: "chat.completion.chunk",
			created: 1,
			model: id,
			choices: [{ index: 0, delta: { role: "assistant", content: "Hello from the gateway." }, finish_reason: "stop" }],
		};
		eventStream(res, `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
	});
	const baseUrl = `${root}/openai/v1/chat/completions/`;
	const apiKey = "test-openai";
	const models = await custom.discover({ baseUrl, apiKey }, resolveKey);
	assert.deepEqual(models.map((model) => model.id), [id]);
	const saved = await custom.save({ name: "Local AI", baseUrl, apiKey, models });
	assert.equal(saved.baseUrl, `${root}/openai/v1`);
	assert.equal(saved.api, "openai-completions");
	await chat(runtime, saved.id, id);
	assert.deepEqual(requests.map(({ method, url }) => [method, url]), [
		["GET", "/openai/v1/models"],
		["POST", "/openai/v1/chat/completions"],
	]);
	for (const request of requests) {
		assert.equal(request.headers.authorization, `Bearer ${apiKey}`);
		assert.equal(request.headers["x-api-key"], undefined);
	}
	assert.equal(JSON.parse(requests[1].body).model, id);
});

test("Claude uses Anthropic Messages and can fetch with the saved key", { timeout: 10_000 }, async (t) => {
	const id = "claude-gateway-model";
	const { custom, runtime, resolveKey, requests, root } = await fixture(t, (req, res) => {
		if (req.method === "GET") return json(res, { data: [{ id, display_name: "Gateway Claude" }] });
		const events = [
			{
				type: "message_start",
				message: {
					id: "msg-test",
					type: "message",
					role: "assistant",
					model: id,
					content: [],
					stop_reason: null,
					stop_sequence: null,
					usage: { input_tokens: 5, output_tokens: 0 },
				},
			},
			{ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
			{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello from the gateway." } },
			{ type: "content_block_stop", index: 0 },
			{ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 4 } },
			{ type: "message_stop" },
		];
		eventStream(res, events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""));
	});
	const baseUrl = `${root}/anthropic/v1`;
	const api = "anthropic-messages";
	const apiKey = "test-claude";
	const saved = await custom.save({ name: "Claude gateway", baseUrl, api, apiKey, models: [{ id }] });
	assert.equal(saved.baseUrl, `${root}/anthropic`);
	assert.equal(saved.hasKey, true);
	assert.equal(saved.apiKey, undefined);
	await chat(runtime, saved.id, id);
	assert.deepEqual(await custom.discover({ id: saved.id, baseUrl, api }, resolveKey), [{ id, name: "Gateway Claude" }]);
	assert.deepEqual(requests.map(({ method, url }) => [method, new URL(url, root).pathname]), [
		["POST", "/anthropic/v1/messages"],
		["GET", "/anthropic/v1/models"],
	]);
	for (const request of requests) {
		assert.equal(request.headers["x-api-key"], apiKey);
		assert.equal(request.headers["anthropic-version"], "2023-06-01");
		assert.equal(request.headers.authorization, undefined);
	}
	assert.equal(JSON.parse(requests[0].body).model, id);
});

test("editing a provider does not send its saved key to a different endpoint", async (t) => {
	const { custom, resolveKey, requests, root } = await fixture(t, (_req, res) => res.writeHead(401).end());
	const input = { name: "Gateway", baseUrl: `${root}/v1`, models: [{ id: "test" }] };
	const saved = await custom.save({ ...input, apiKey: "saved-key" });
	const changed = { ...input, id: saved.id, baseUrl: `${root}/different/v1` };
	await assert.rejects(custom.discover(changed, resolveKey), /re-enter the API key/i);
	await assert.rejects(custom.save(changed), /re-enter the API key/i);
	assert.equal(custom.list()[0].baseUrl, input.baseUrl);
	assert.equal(requests.length, 0);
});

test("discovery refuses redirects and non-HTTP URLs", async (t) => {
	const { custom, resolveKey, requests, root } = await fixture(t, (req, res) => {
		if (req.url === "/models") return res.writeHead(302, { location: "/other" }).end();
		json(res, { data: [{ id: "other" }] });
	});
	await assert.rejects(custom.discover({ baseUrl: "file:///v1" }, resolveKey), /http:\/\/ or https:\/\//);
	await assert.rejects(custom.discover({ baseUrl: root, apiKey: "test" }, resolveKey), /redirect/i);
	assert.deepEqual(requests.map(({ url }) => url), ["/models"]);
});

test("discovery keeps models beyond the first 300 in a large catalog", async (t) => {
	const data = Array.from({ length: 474 }, (_, i) => ({ id: `gateway/model-${i}`, name: `Model ${i}` }));
	data.push({ id: "gateway/new-model:free", name: "New model (free)" });
	const { custom, resolveKey, root } = await fixture(t, (_req, res) => json(res, { data }));
	assert.deepEqual(await custom.discover({ baseUrl: `${root}/api/v1` }, resolveKey), data);
});

test("models can be added by ID without discovery or a key, without changing other providers", async (t) => {
	const { custom, runtime, root } = await fixture(t, (_req, res) => res.writeHead(404).end());
	const other = { baseUrl: "https://api.openai.com/v1" };
	writeFileSync(custom.file, JSON.stringify({ providers: { openai: other } }));
	const saved = await custom.save({ name: "Local", baseUrl: `${root}/v1`, models: [{ id: "manual-model" }] });
	assert.equal(saved.hasKey, false);
	await runtime.refresh({ allowNetwork: false, providers: [saved.id] });
	assert.equal((await runtime.getAvailable(saved.id))[0]?.id, "manual-model");
	assert.equal(custom.remove(saved.id), true);
	assert.deepEqual(JSON.parse(readFileSync(custom.file, "utf8")), { providers: { openai: other } });
});
