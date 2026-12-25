/**
 * dsh-mobile-shell - DSH session affinity bridge for the local Qwen provider.
 *
 * DSH passes its real session id to pi-ai. With `cacheRetention: "long"` on the
 * provider, pi-ai puts that id in the request body as `prompt_cache_key`.
 * Basalt's session affinity reads HTTP headers (or a body `session_id`), not
 * that field. This tiny loopback proxy converts `prompt_cache_key` into the
 * `x-session-id` header Basalt understands and forwards to the model server.
 *
 * DSH's `llm-pi-ai` provider is configured with
 *   baseURL: http://127.0.0.1:18080/v1
 * and the proxy forwards to Basalt on 127.0.0.1:8080.
 *
 * We also remove prompt_cache_key / prompt_cache_retention from the body before
 * forwarding so Basalt sees the same request it saw before this bridge.
 */
import http from "node:http";
import { appendFileSync } from "node:fs";
import { createHash } from "node:crypto";

const name = "dsh-mobile-qwen-affinity-proxy";
const inject = [];

const LISTEN_HOST = "127.0.0.1";
const LISTEN_PORT = Number(process.env.DSH_QWEN_PROXY_PORT || 18080);
const UPSTREAM_HOST = "127.0.0.1";
const UPSTREAM_PORT = Number(process.env.DSH_QWEN_UPSTREAM_PORT || 8080);
const LOG_FILE = process.env.DSH_QWEN_PROXY_LOG || "D:\\Basalt\\qwen-affinity-proxy.log";
const MAX_BODY_BYTES = 256 * 1024 * 1024;

function log(line) {
	try {
		appendFileSync(LOG_FILE, `${new Date().toISOString()} ${line}\n`);
	} catch {
		/* logging is diagnostic only */
	}
}

function headerSafe(value) {
	if (typeof value === "string" && value.length > 0 && value.length <= 256 && /^[\x21-\x7E]+$/u.test(value)) return value;
	return createHash("sha256").update(String(value)).digest("hex").slice(0, 32);
}

function rewriteBody(buffer, contentType) {
	if (buffer.length === 0 || typeof contentType !== "string" || !contentType.toLowerCase().includes("application/json")) {
		return { body: buffer, sessionId: null };
	}
	let parsed;
	try {
		parsed = JSON.parse(buffer.toString("utf8"));
	} catch {
		return { body: buffer, sessionId: null };
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { body: buffer, sessionId: null };
	if (typeof parsed.prompt_cache_key !== "string" || parsed.prompt_cache_key.length === 0) {
		return { body: buffer, sessionId: null };
	}
	const sessionId = headerSafe(parsed.prompt_cache_key);
	delete parsed.prompt_cache_key;
	delete parsed.prompt_cache_retention;
	return { body: Buffer.from(JSON.stringify(parsed)), sessionId };
}

function handleRequest(req, res) {
	const chunks = [];
	let size = 0;
	let tooLarge = false;

	req.on("data", (chunk) => {
		size += chunk.length;
		if (size > MAX_BODY_BYTES) {
			tooLarge = true;
			return;
		}
		chunks.push(chunk);
	});

	req.on("end", () => {
		if (tooLarge) {
			res.writeHead(413, { "content-type": "application/json" });
			res.end(JSON.stringify({ error: { type: "payload_too_large", message: "qwen affinity proxy: request body too large" } }));
			return;
		}
		const incoming = Buffer.concat(chunks);
		const rewritten = rewriteBody(incoming, req.headers["content-type"]);
		const body = rewritten.body;

		if (typeof req.url === "string" && req.url.includes("/chat/completions")) {
			log(rewritten.sessionId === null
				? `no-session ${req.method} ${req.url}`
				: `session ${rewritten.sessionId} ${req.method} ${req.url}`);
		}

		const headers = { ...req.headers };
		for (const key of ["host", "content-length", "transfer-encoding", "connection", "keep-alive", "upgrade", "proxy-connection"]) {
			delete headers[key];
		}
		if (rewritten.sessionId !== null) headers["x-session-id"] = rewritten.sessionId;
		headers.host = `${UPSTREAM_HOST}:${UPSTREAM_PORT}`;
		headers["content-length"] = String(body.length);

		const upstream = http.request({
			host: UPSTREAM_HOST,
			port: UPSTREAM_PORT,
			method: req.method,
			path: req.url,
			headers,
		}, (upstreamResponse) => {
			const responseHeaders = { ...upstreamResponse.headers };
			for (const key of ["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"]) {
				delete responseHeaders[key];
			}
			res.writeHead(upstreamResponse.statusCode || 502, responseHeaders);
			upstreamResponse.pipe(res);
			upstreamResponse.on("error", () => {
				try { res.destroy(); } catch { /* already gone */ }
			});
		});

		upstream.on("error", (error) => {
			log(`upstream error ${req.method} ${req.url}: ${error.message}`);
			if (!res.headersSent) res.writeHead(502, { "content-type": "application/json" });
			if (!res.writableEnded) {
				res.end(JSON.stringify({ error: { type: "proxy_error", message: `qwen affinity proxy: ${error.message}` } }));
			}
		});

		if (body.length > 0) upstream.write(body);
		upstream.end();
	});

	req.on("error", (error) => {
		log(`client error ${req.method} ${req.url}: ${error.message}`);
		if (!res.headersSent) res.writeHead(400, { "content-type": "application/json" });
		if (!res.writableEnded) res.end(JSON.stringify({ error: { type: "client_error", message: error.message } }));
	});
}

function apply(ctx) {
	const server = http.createServer(handleRequest);
	server.on("clientError", (_error, socket) => {
		if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
	});
	server.on("error", (error) => {
		log(`listen error ${LISTEN_HOST}:${LISTEN_PORT}: ${error.message}`);
	});
	ctx.effect(() => {
		server.listen(LISTEN_PORT, LISTEN_HOST, () => {
			log(`listening ${LISTEN_HOST}:${LISTEN_PORT} -> ${UPSTREAM_HOST}:${UPSTREAM_PORT}`);
		});
		return () => new Promise((resolve) => {
			try { server.closeAllConnections?.(); } catch { /* ignore */ }
			server.close(() => resolve());
		});
	}, "mobile-shell: qwen affinity proxy");
}

export { apply, inject, name };
