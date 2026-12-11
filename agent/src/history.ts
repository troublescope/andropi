/**
 * "Clear all history": removes every saved session and AndroPI's per-project
 * checkpoint repositories. Nothing else is
 * touched: never project files, settings, keys, skills, templates or MCP
 * configuration. Each removal is tried on its own and failures are collected,
 * so one bad path cannot stop the rest or throw out of here.
 */

import { existsSync, readdirSync, rmSync, rmdirSync, statSync, unlinkSync } from "node:fs";
import { join, sep } from "node:path";

export interface ClearTarget {
	/** Session file (JSONL) to remove. */
	path: string;
	/** The folder the session worked in. */
	cwd: string;
}

export interface ClearResult {
	sessions: number;
	checkpoints: number;
	errors: string[];
}

/** Checkpoint repos are named after `sha1(cwd).slice(0, 16)` (checkpoints.ts). */
const CHECKPOINT_DIR = /^[0-9a-f]{16}$/;

export function clearHistory(opts: {
	sessions: ClearTarget[];
	/** Session files must live under here; anything else is refused. */
	sessionsRoot: string;
	/** AndroPI's bare checkpoint repos. */
	checkpointsRoot: string;
	/** A session file to leave alone (the freshly opened one). */
	keep?: string;
}): ClearResult {
	const result: ClearResult = { sessions: 0, checkpoints: 0, errors: [] };
	const fail = (what: string, path: string, e: unknown) => {
		result.errors.push(`${what} ${path}: ${(e as Error)?.message ?? e}`);
	};

	// Sessions: files, then the per-folder directories they leave empty.
	const root = opts.sessionsRoot.endsWith(sep) ? opts.sessionsRoot : opts.sessionsRoot + sep;
	for (const s of opts.sessions) {
		if (opts.keep && s.path === opts.keep) continue;
		if (!s.path.startsWith(root)) {
			fail("session outside", opts.sessionsRoot, new Error(s.path));
			continue;
		}
		if (!existsSync(s.path)) continue;
		try {
			unlinkSync(s.path);
			result.sessions++;
		} catch (e) {
			fail("session", s.path, e);
		}
	}
	if (existsSync(opts.sessionsRoot)) {
		for (const name of readdirSync(opts.sessionsRoot)) {
			const dir = join(opts.sessionsRoot, name);
			try {
				if (statSync(dir).isDirectory() && readdirSync(dir).length === 0) rmdirSync(dir);
			} catch (e) {
				fail("session folder", dir, e);
			}
		}
	}

	// Checkpoints: one bare repository per project folder.
	if (existsSync(opts.checkpointsRoot)) {
		for (const name of readdirSync(opts.checkpointsRoot)) {
			const dir = join(opts.checkpointsRoot, name);
			if (!CHECKPOINT_DIR.test(name) || !statSync(dir).isDirectory()) continue;
			try {
				rmSync(dir, { recursive: true, force: true });
				result.checkpoints++;
			} catch (e) {
				fail("checkpoints", dir, e);
			}
		}
	}
	return result;
}
