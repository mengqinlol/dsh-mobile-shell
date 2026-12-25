/**
 * dsh-mobile-shell - local Qwen service switch.
 *
 * The mobile shell's Qwen tab shows the Basalt Qwen4 service state and a
 * start / stop switch. This host half registers three exact routes on the
 * Connection transport; they ride the same cookie / Host checks as the GUI:
 *
 *   GET  /api/qwen-service.status   current service state (from Basalt's /health)
 *   POST /api/qwen-service.start    start the detached Basalt server
 *   POST /api/qwen-service.stop     kill the Basalt server process tree
 *
 * The server is started detached, so it outlives the request and the DSH host.
 * Paths are configurable through DSH_QWEN_* environment variables; the defaults
 * match this machine's Basalt install.
 */
import { execFile, spawn } from "node:child_process";
import { closeSync, existsSync, openSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";

const name = "dsh-mobile-qwen-service";
const inject = ["connection"];

const STATUS_PATH = "/api/qwen-service.status";
const START_PATH = "/api/qwen-service.start";
const STOP_PATH = "/api/qwen-service.stop";

const HOST = "127.0.0.1";
const PORT = 8080;
const BASALT_DIR = process.env.DSH_QWEN_BASALT_DIR || "D:\\Basalt\\basalt-v0.10.0-windows-x64";
const BASALT_EXE = process.env.DSH_QWEN_BASALT_EXE || join(BASALT_DIR, "bin", "basalt.exe");
const BASALT_CONFIG = process.env.DSH_QWEN_BASALT_CONFIG || join(BASALT_DIR, "basalt_config.json");
const HEALTH_URL = process.env.DSH_QWEN_HEALTH_URL || `http://${HOST}:${PORT}/health`;
const OUT_LOG = join(BASALT_DIR, "mobile-serve.out.log");
const ERR_LOG = join(BASALT_DIR, "mobile-serve.err.log");

/** "starting" / "stopping" while a start or stop is in progress, else null. */
let busy = null;
/** PID of the detached top-level basalt.exe started by this host half. */
let lastPid = null;

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchHealth(timeoutMs = 1200) {
	try {
		const response = await fetch(HEALTH_URL, {
			headers: { accept: "application/json" },
			signal: AbortSignal.timeout(timeoutMs),
		});
		if (!response.ok) return null;
		const data = await response.json();
		return data && typeof data === "object" ? data : null;
	} catch {
		return null;
	}
}

function isAlive(pid) {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

function runFile(file, args, timeoutMs = 15000) {
	return new Promise((resolve) => {
		execFile(file, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 }, (error, stdout, stderr) => {
			resolve({
				code: error ? (typeof error.code === "number" ? error.code : 1) : 0,
				stdout: String(stdout || ""),
				stderr: String(stderr || ""),
			});
		});
	});
}

function portOpen(host, port, timeoutMs = 500) {
	return new Promise((resolve) => {
		const socket = connect({ host, port });
		let done = false;
		const finish = (value) => {
			if (done) return;
			done = true;
			socket.destroy();
			resolve(value);
		};
		socket.setTimeout(timeoutMs, () => finish(false));
		socket.once("connect", () => finish(true));
		socket.once("error", () => finish(false));
	});
}

function healthState(health) {
	const loaded = health.loaded === true;
	const loading = health.loading === true;
	return {
		ok: true,
		state: loaded ? "running" : "starting",
		loaded,
		loading,
		model: health.model ?? null,
		max_context: health.max_context ?? null,
		images: health.images ?? null,
		api_key: health.api_key ?? null,
		service: health.service ?? null,
		busy,
		pid: lastPid,
	};
}

async function readStatus() {
	if (busy === "stopping") {
		const health = await fetchHealth(800);
		if (health === null) {
			return { ok: true, state: "stopping", loaded: false, loading: false, busy, pid: lastPid };
		}
		return { ...healthState(health), state: "stopping", busy };
	}
	const health = await fetchHealth();
	if (health !== null) return healthState(health);
	if (busy === "starting" || (lastPid !== null && isAlive(lastPid))) {
		return {
			ok: true,
			state: "starting",
			loaded: false,
			loading: true,
			busy,
			pid: lastPid,
			model: null,
			max_context: null,
			images: null,
			api_key: null,
		};
	}
	if (lastPid !== null && !isAlive(lastPid)) lastPid = null;
	return { ok: true, state: "stopped", loaded: false, loading: false, busy, pid: null };
}

async function startService() {
	if (busy !== null) return readStatus();
	const existing = await fetchHealth();
	if (existing !== null) return healthState(existing);
	if (!existsSync(BASALT_EXE)) {
		return { ok: false, state: "error", error: `找不到 Basalt 可执行文件：${BASALT_EXE}` };
	}
	if (!existsSync(BASALT_CONFIG)) {
		return { ok: false, state: "error", error: `找不到 Basalt 配置文件：${BASALT_CONFIG}` };
	}
	if (await portOpen(HOST, PORT)) {
		return { ok: false, state: "error", error: `端口 ${PORT} 已被占用，但 Basalt 的健康检查没有响应` };
	}
	busy = "starting";
	let outFd = null;
	let errFd = null;
	try {
		outFd = openSync(OUT_LOG, "a");
		errFd = openSync(ERR_LOG, "a");
		const child = spawn(BASALT_EXE, ["serve", "--config", BASALT_CONFIG], {
			cwd: BASALT_DIR,
			detached: true,
			windowsHide: true,
			stdio: ["ignore", outFd, errFd],
		});
		lastPid = Number.isInteger(child.pid) ? child.pid : null;
		child.once("error", () => {
			if (lastPid === child.pid) lastPid = null;
		});
		child.unref();
		busy = null;
		return { ok: true, state: "starting", loaded: false, loading: true, busy: null, pid: lastPid };
	} catch (error) {
		busy = null;
		return { ok: false, state: "error", error: error instanceof Error ? error.message : String(error) };
	} finally {
		if (outFd !== null) {
			try { closeSync(outFd); } catch { /* already closed */ }
		}
		if (errFd !== null) {
			try { closeSync(errFd); } catch { /* already closed */ }
		}
		if (busy === "starting") busy = null;
	}
}

async function findServerPids() {
	const script = "Get-CimInstance Win32_Process -Filter \"Name='basalt.exe'\" | " +
		"Where-Object { $_.CommandLine -like '*serve*' -and $_.CommandLine -like '*basalt_config.json*' } | " +
		"ForEach-Object { $_.ProcessId }";
	const result = await runFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], 15000);
	if (result.code !== 0) return null;
	return result.stdout
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => /^\d+$/.test(line))
		.map(Number);
}

async function stopService() {
	if (busy !== null) return readStatus();
	busy = "stopping";
	let failure = null;
	try {
		const found = await findServerPids();
		const targets = new Set(Array.isArray(found) ? found : []);
		if (targets.size === 0 && lastPid !== null && isAlive(lastPid)) targets.add(lastPid);
		if (targets.size === 0) {
			const health = await fetchHealth(800);
			if (health !== null) failure = "服务在响应，但没有找到对应的 basalt.exe 进程";
		} else {
			for (const pid of targets) {
				await runFile("taskkill.exe", ["/PID", String(pid), "/T", "/F"], 15000);
			}
			lastPid = null;
			for (let i = 0; i < 20; i += 1) {
				const health = await fetchHealth(600);
				if (health === null) break;
				await sleep(500);
			}
		}
	} catch (error) {
		failure = error instanceof Error ? error.message : String(error);
	} finally {
		busy = null;
	}
	const status = await readStatus();
	if (failure !== null) {
		status.ok = false;
		status.error = failure;
		if (status.state === "running") status.state = "error";
	}
	return status;
}

function jsonResponse(body, status = 200) {
	return Response.json(body, {
		status,
		headers: { "cache-control": "no-store" },
	});
}

function safeRoute(handler) {
	return async () => {
		try {
			return jsonResponse(await handler());
		} catch (error) {
			return jsonResponse({ ok: false, state: "error", error: error instanceof Error ? error.message : String(error) });
		}
	};
}

/**
 * @param ctx - plugin context (`inject: ["connection"]`).
 */
function apply(ctx) {
	ctx.effect(
		() =>
			ctx.connection.fetch.register({
				path: STATUS_PATH,
				methods: ["GET"],
				requestBody: "buffered",
				fetch: safeRoute(readStatus),
			}),
		"mobile-shell: qwen service status",
	);
	ctx.effect(
		() =>
			ctx.connection.fetch.register({
				path: START_PATH,
				methods: ["POST"],
				requestBody: "buffered",
				fetch: safeRoute(startService),
			}),
		"mobile-shell: qwen service start",
	);
	ctx.effect(
		() =>
			ctx.connection.fetch.register({
				path: STOP_PATH,
				methods: ["POST"],
				requestBody: "buffered",
				fetch: safeRoute(stopService),
			}),
		"mobile-shell: qwen service stop",
	);
}

export { apply, inject, name };

/** Exposed for smoke tests (without registering routes). */
export const internals = {
	readStatus,
	startService,
	stopService,
	fetchHealth,
	healthState,
	isAlive,
	portOpen,
	STATUS_PATH,
	START_PATH,
	STOP_PATH,
};
