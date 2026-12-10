/**
 * Custom endpoints: providers that pi has no built-in entry for, defined in
 * `<agentDir>/models.json`.
 *
 * pi reads this file and handles streaming through its built-in APIs. A custom
 * gateway can speak OpenAI Chat Completions, Anthropic Messages, or another
 * supported protocol. This module manages the config and model discovery;
 * the caller refreshes ModelRuntime after changes.
 *
 * Only ids with the `custom-` prefix are managed here; anything else in
 * models.json (hand-written overrides, `modelOverrides`, ...) is left alone.
 */

import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The API shapes pi implements; a custom endpoint has to speak one of them. */
export const CUSTOM_APIS = [
	{ id: "openai-completions", label: "OpenAI Chat Completions" },
	{ id: "anthropic-messages", label: "Anthropic Messages (Claude)" },
	{ id: "openai-responses", label: "OpenAI Responses" },
	{ id: "google-generative-ai", label: "Google Gemini" },
	{ id: "mistral-conversations", label: "Mistral conversations" },
] as const;

export type CustomApi = (typeof CUSTOM_APIS)[number]["id"];
const DEFAULT_API = "openai-completions";

/** Our ids are prefixed so they never collide with pi's built-in providers. */
const OWN_PREFIX = "custom-";
/** pi requires a resolvable key; local servers ignore this one. */
const NO_KEY = "not-needed";

export interface CustomModel {
	id: string;
	name?: string;
}

export interface CustomEndpointInput {
	/** Kept on edit; generated from the name for a new provider. */
	id?: string;
	baseUrl: string;
	api?: string;
	/** Blank keeps the key for an unchanged endpoint, or uses NO_KEY. */
	apiKey?: string;
}

export interface CustomProviderInput extends CustomEndpointInput {
	name: string;
	contextWindow?: number;
	maxTokens?: number;
	/** The provider's models accept image input. */
	images?: boolean;
	models: { id: string; name?: string }[];
}

export interface CustomProvider {
	id: string;
	name: string;
	baseUrl: string;
	api: string;
	hasKey: boolean;
	images: boolean;
	models: CustomModel[];
}

type ModelJson = { id: string; name?: string; contextWindow?: number; maxTokens?: number; input?: string[] };
type ProviderJson = { name?: string; baseUrl?: string; api?: string; apiKey?: string; models?: ModelJson[] };
type ModelsJson = { providers?: Record<string, ProviderJson>; [key: string]: unknown };

function parseApi(value: string = DEFAULT_API): CustomApi {
	const api = CUSTOM_APIS.find((a) => a.id === value)?.id;
	if (!api) throw new Error(`Unknown API type "${value}".`);
	return api;
}

function normalizeBaseUrl(value: string, api: CustomApi): string {
	const raw = value.trim();
	if (!raw) throw new Error("Enter the base URL first.");
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new Error("Enter a valid base URL, e.g. https://gateway.example.com/v1.");
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new Error("The endpoint must be http:// or https://.");
	}
	if (url.username || url.password || url.search || url.hash) {
		throw new Error("The base URL cannot include credentials, a query string or a fragment.");
	}
	let path = url.pathname.replace(/\/+$/, "");
	// Pi's Anthropic client appends /v1/messages; the OpenAI clients append
	// /chat/completions or /responses to the versioned base URL supplied by the user.
	if (api === "anthropic-messages") path = path.replace(/\/v1(?:\/messages)?$/, "");
	if (api === "openai-completions") path = path.replace(/\/chat\/completions$/, "");
	if (api === "openai-responses") path = path.replace(/\/responses$/, "");
	return `${url.origin}${path}`;
}

function retainedApiKey(entry: ProviderJson | undefined, api: CustomApi, baseUrl: string): string | undefined {
	if (!entry?.apiKey || entry.apiKey === NO_KEY) return undefined;
	if ((entry.api ?? DEFAULT_API) !== api || !entry.baseUrl || normalizeBaseUrl(entry.baseUrl, api) !== baseUrl) {
		throw new Error("Re-enter the API key when changing the base URL or protocol.");
	}
	return entry.apiKey;
}

export class CustomModels {
	private readonly agentDir: string;

	constructor(agentDir: string) {
		this.agentDir = agentDir;
	}

	get file() {
		return join(this.agentDir, "models.json");
	}

	/** Returns our own file as-is; a syntax error here must not hide pi's message. */
	private read(): ModelsJson {
		if (!existsSync(this.file)) return {};
		let parsed: unknown;
		try {
			parsed = JSON.parse(readFileSync(this.file, "utf8"));
		} catch (e) {
			throw new Error(`models.json is not valid JSON: ${(e as Error).message}`);
		}
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			throw new Error("models.json must contain a JSON object.");
		}
		return parsed as ModelsJson;
	}

	private write(config: ModelsJson) {
		writeFileSync(this.file, `${JSON.stringify(config, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
	}

	/** Every custom provider currently configured, sorted by name. */
	list(): CustomProvider[] {
		let config: ModelsJson;
		try {
			config = this.read();
		} catch {
			// A hand-edited models.json still belongs to pi to report; just list nothing.
			return [];
		}
		return Object.entries(config.providers ?? {})
			.filter(([id]) => id.startsWith(OWN_PREFIX))
			.map(([id, entry]) => ({
				id,
				name: entry.name ?? id,
				baseUrl: entry.baseUrl ?? "",
				api: entry.api ?? DEFAULT_API,
				hasKey: !!entry.apiKey && entry.apiKey !== NO_KEY,
				images: (entry.models ?? []).some((m) => (m.input ?? []).includes("image")),
				models: (entry.models ?? []).map((m) => ({ id: m.id, name: m.name ?? m.id })),
			}))
			.sort((a, b) => a.name.localeCompare(b.name));
	}

	/** Creates or replaces our provider, keeping the rest of models.json intact. */
	async save(input: CustomProviderInput): Promise<CustomProvider> {
		const name = String(input.name ?? "").trim();
		if (!name) throw new Error("Give the endpoint a name.");

		const api = parseApi(input.api);
		const baseUrl = normalizeBaseUrl(String(input.baseUrl ?? ""), api);

		const seen = new Set<string>();
		const models: ModelJson[] = [];
		for (const raw of input.models ?? []) {
			const id = String(raw?.id ?? "").trim();
			if (!id || seen.has(id)) continue;
			seen.add(id);
			const model: ModelJson = { id, name: String(raw?.name ?? "").trim() || undefined };
			const contextWindow = Number(input.contextWindow);
			const maxTokens = Number(input.maxTokens);
			if (Number.isFinite(contextWindow) && contextWindow > 0) model.contextWindow = Math.round(contextWindow);
			if (Number.isFinite(maxTokens) && maxTokens > 0) model.maxTokens = Math.round(maxTokens);
			if (input.images) model.input = ["text", "image"];
			models.push(model);
		}
		if (!models.length) {
			throw new Error("Add at least one model id, or fetch them from the server.");
		}

		const config = this.read();
		// An id round-tripped from the app stays stable, so edits replace instead of stack up.
		const id = input.id?.startsWith(OWN_PREFIX) ? input.id : this.uniqueId(name);
		// A placeholder keeps keyless models available in Pi. For edits, keep
		// credentials only when the endpoint is unchanged.
		const given = String(input.apiKey ?? "").trim();
		const apiKey = given || retainedApiKey(config.providers?.[id], api, baseUrl) || NO_KEY;
		const entry: ProviderJson = { name, baseUrl, api, apiKey, models };
		config.providers = { ...(config.providers ?? {}), [id]: entry };
		this.write(config);
		return {
			id,
			name,
			baseUrl,
			api,
			hasKey: apiKey !== NO_KEY,
			images: models.some((m) => (m.input ?? []).includes("image")),
			models: models.map((m) => ({ id: m.id, name: m.name ?? m.id })),
		};
	}

	/** Drops one of our providers; other entries in the file are untouched. */
	remove(providerId: string): boolean {
		if (!providerId.startsWith(OWN_PREFIX)) return false;
		const config = this.read();
		const providers = config.providers;
		if (!providers || !(providerId in providers)) return false;
		delete providers[providerId];
		if (!Object.keys(providers).length) delete config.providers;
		if (!Object.keys(config).length) rmSync(this.file, { force: true });
		else this.write(config);
		return true;
	}

	/** `custom-<slug>`, made unique against everything already in the file. */
	private uniqueId(name: string) {
		const slug =
			name
				.toLowerCase()
				.replace(/[^a-z0-9]+/g, "-")
				.replace(/^-+|-+$/g, "")
				.slice(0, 32) || "endpoint";
		const taken = new Set(Object.keys(this.read().providers ?? {}));
		let id = `${OWN_PREFIX}${slug}`;
		for (let n = 2; taken.has(id); n++) id = `${OWN_PREFIX}${slug}-${n}`;
		return id;
	}

	/** Lists models with the same base URL and protocol as the chat client. */
	async discover(input: CustomEndpointInput, resolveKey: (id: string) => Promise<string | undefined>): Promise<CustomModel[]> {
		const api = parseApi(input.api);
		const baseUrl = normalizeBaseUrl(input.baseUrl, api);
		let key = input.apiKey?.trim();
		if (!key && input.id?.startsWith(OWN_PREFIX)) {
			const entry = this.read().providers?.[input.id];
			if (retainedApiKey(entry, api, baseUrl)) {
				key = await resolveKey(input.id);
				if (!key) throw new Error("The saved API key is unavailable. Enter the key to fetch models.");
			}
		}
		key ||= NO_KEY;
		const anthropic = api === "anthropic-messages";
		const url = `${baseUrl}${anthropic ? "/v1/models" : "/models"}`;
		const headers: Record<string, string> = { accept: "application/json" };
		if (anthropic) {
			headers["x-api-key"] = key;
			headers["anthropic-version"] = "2023-06-01";
		} else {
			headers.authorization = `Bearer ${key}`;
		}
		const signal = AbortSignal.timeout(20_000);
		let response: Response;
		try {
			// Do not forward credentials, including x-api-key, to a redirect target.
			response = await fetch(url, { headers, redirect: "manual", signal });
		} catch {
			if (signal.aborted) throw new Error("Fetching models timed out.");
			throw new Error(`Could not reach ${url}. Check the base URL and network connection.`);
		}
		if (!response.ok) {
			await response.body?.cancel();
			if (response.status >= 300 && response.status < 400) {
				throw new Error("Model discovery was redirected. Use the final base URL or enter model IDs manually.");
			}
			throw new Error(`Model discovery returned HTTP ${response.status}. Check the URL and key, or enter model IDs manually.`);
		}
		let body: any;
		try {
			body = await response.json();
		} catch {
			if (signal.aborted) throw new Error("Fetching models timed out.");
			throw new Error(`${url} did not answer with JSON.`);
		}
		const list: any[] = Array.isArray(body?.data)
			? body.data
			: Array.isArray(body?.models)
				? body.models
				: Array.isArray(body)
					? body
					: [];
		const models = list
			.map((m) => ({
				id: String(m?.id ?? m?.name ?? "").trim(),
				name: String(m?.display_name ?? m?.name ?? "").trim() || undefined,
			}))
			.filter((m) => m.id)
			.slice(0, 300);
		if (!models.length) throw new Error("The server answered but listed no model ids.");
		return models;
	}
}