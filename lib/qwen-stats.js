/**
 * dsh-mobile-shell - read-only statistics for the local Qwen service.
 *
 * The mobile Qwen panel polls /api/qwen-service.stats while it is open. This
 * host half asks Basalt's local HTTP API for its live engine figures and trims
 * them to what the panel shows. It never changes service state.
 *
 *   /v1/status             concurrency, GPU/RAM, context, last timings
 *   /metrics?format=json   engine, live, hardware, totals, best, conversation
 *   /slots                 per-slot state, tok/s, ctx_used
 */
const name = "dsh-mobile-qwen-stats";
const inject = ["connection"];

const STATS_PATH = "/api/qwen-service.stats";
const STATUS_URL = process.env.DSH_QWEN_STATUS_URL || "http://127.0.0.1:8080/v1/status";
const METRICS_URL = process.env.DSH_QWEN_METRICS_URL || "http://127.0.0.1:8080/metrics?format=json";
const SLOTS_URL = process.env.DSH_QWEN_SLOTS_URL || "http://127.0.0.1:8080/slots";

async function fetchJson(url, timeoutMs = 2000) {
	try {
		const response = await fetch(url, {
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

function finite(value) {
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function pick(source, keys) {
	const out = {};
	for (const key of keys) {
		const value = source && typeof source === "object" ? source[key] : undefined;
		if (value !== undefined) out[key] = value;
	}
	return out;
}

async function readStats() {
	const [status, metrics, rawSlots] = await Promise.all([
		fetchJson(STATUS_URL),
		fetchJson(METRICS_URL),
		fetchJson(SLOTS_URL),
	]);
	if (status === null) return { ok: true, available: false };

	const concurrency = status.concurrency || {};
	const lastTimings = status.last_timings || {};
	const context = status.context || {};
	const live = (metrics && metrics.live) || {};
	const engine = (metrics && metrics.engine) || {};
	const hardware = (metrics && metrics.hardware) || {};
	const hardwareStatic = (metrics && metrics.hardware_static) || {};
	const totals = (metrics && metrics.totals) || {};
	const best = (metrics && metrics.best) || {};
	const conversation = (metrics && metrics.conversation) || {};
	const gpuStatic = Array.isArray(hardwareStatic.gpus) && hardwareStatic.gpus[0] ? hardwareStatic.gpus[0] : {};
	const gpuMetrics = Array.isArray(hardware.gpus) && hardware.gpus[0] ? hardware.gpus[0] : {};
	const gpu = (status.machine && status.machine.gpu) || {};
	const ram = (status.machine && status.machine.ram) || {};
	const model = Array.isArray(status.models) && status.models[0] ? status.models[0] : null;
	const lastRequest = metrics && Array.isArray(metrics.requests) && metrics.requests[0] ? metrics.requests[0] : null;
	const slots = Array.isArray(rawSlots) ? rawSlots : [];

	// Per-slot figures: sum only the slots that are processing. An idle slot's
	// ctx_used is a cached conversation, not a running request's KV.
	let activeSlots = null;
	let decodeTps = null;
	let runningKv = null;
	if (Array.isArray(rawSlots)) {
		activeSlots = 0;
		decodeTps = 0;
		runningKv = 0;
		for (const slot of slots) {
			if (!slot || slot.is_processing !== true) continue;
			activeSlots += 1;
			const rate = finite(slot.tok_s);
			if (rate !== null && rate > 0) decodeTps += rate;
			const used = finite(slot.ctx_used);
			if (used !== null && used > 0) runningKv += used;
		}
	}
	if (decodeTps === null) decodeTps = finite(live.tok_s);
	if (activeSlots === null) activeSlots = finite(live.slots && live.slots.active);
	const kvRunning = finite(live.kv && live.kv.used_tokens) ?? runningKv;
	const kvCapacity = finite(live.kv && live.kv.capacity_tokens) ?? finite(context.elastic_kv_ceiling);
	const kvType = engine.kv ?? (model && model.basalt ? model.basalt.kv : null);

	return {
		ok: true,
		available: true,
		captured_at: Date.now(),
		state: status.loaded === true ? "running" : "starting",
		model: engine.model ?? (model && model.id) ?? null,
		engine_version: engine.version ?? (metrics && metrics.engine && metrics.engine.engine) ?? null,
		uptime_s: finite(status.uptime_s),
		concurrency: pick(concurrency, ["serving", "requested", "running", "queued", "preempted", "preemptions"]),
		throughput: {
			decode_tps: decodeTps,
			prefill_tps: finite(live.prefill_tok_s_mean) ?? finite(lastTimings.prompt_per_second),
			last_prefill_tps: finite(lastTimings.read_per_second) ?? finite(lastTimings.prompt_per_second),
			active_slots: activeSlots,
			live_state: live.state ?? null,
			live_phase: live.phase ?? null,
		},
		gpu: {
			name: gpu.name ?? gpuStatic.name ?? null,
			used_mib: finite(gpu.used_mib),
			total_mib: finite(gpu.total_mib),
			util_pct: finite(gpu.util_pct),
			temp_c: finite(gpu.temp_c),
			power_w: finite(gpu.power_w),
			power_limit_w: finite(gpuMetrics.power_limit),
			mem_used_peak_mib: finite(gpuMetrics.mem_used_peak) !== null ? Math.round(gpuMetrics.mem_used_peak / 1048576) : null,
			pcie_rx_mb: finite(gpuMetrics.pcie_rx_mb),
			pcie_tx_mb: finite(gpuMetrics.pcie_tx_mb),
		},
		ram: {
			used_gib: finite(ram.used_gib),
			total_gib: finite(ram.total_gib),
		},
		cpu: {
			util_pct: finite(hardware.cpu),
			name: hardwareStatic.cpu_name ?? null,
			cores: finite(hardwareStatic.cores),
			threads: finite(hardwareStatic.threads),
		},
		system: {
			driver: hardwareStatic.driver ?? null,
			cuda: hardwareStatic.cuda ?? null,
			ram_experts_mib: finite(engine.ram_experts_mib),
			total_requests: finite(status.activity && status.activity.requests),
			in_flight: finite(status.activity && status.activity.in_flight),
			last_request_at: finite(status.activity && status.activity.last_request_at),
		},
		kv: {
			type: kvType,
			used_tokens: kvRunning,
			capacity_tokens: kvCapacity,
			native_context: finite(context.native),
			max_positions: finite(context.max_positions),
			resident_tokens: finite(engine.kv_resident),
		},
		slots: slots.map((slot) => ({
			id: finite(slot.id),
			state: slot.state ?? null,
			processing: slot.is_processing === true,
			tok_s: finite(slot.tok_s),
			ctx_used: finite(slot.ctx_used),
			generated: finite(slot.generated),
			prompt_tokens: finite(slot.prompt_tokens),
			path: slot.path ?? null,
		})),
		last: {
			id: lastRequest ? lastRequest.id ?? null : null,
			slot: lastRequest ? finite(lastRequest.slot) : null,
			finish: lastRequest ? lastRequest.finish ?? null : null,
			duration_s: lastRequest ? finite(lastRequest.duration_s) : null,
			prompt_tokens: lastRequest ? finite(lastRequest.prompt_tokens) : finite(lastTimings.prompt_n),
			cached_tokens: lastRequest ? finite(lastRequest.reused) : finite(lastTimings.cache_n),
			output_tokens: lastRequest ? finite(lastRequest.output_tokens) : finite(lastTimings.predicted_n),
			prefill_ms: lastRequest ? finite(lastRequest.prompt_ms) : finite(lastTimings.prompt_ms),
			prefill_tps: finite(lastTimings.prompt_per_second),
			read_tps: finite(lastTimings.read_per_second),
			decode_tps: lastRequest ? finite(lastRequest.decode_tok_s) : finite(lastTimings.predicted_per_second),
			ttft_s: lastRequest ? finite(lastRequest.ttft_s) : null,
			hit_rate: lastRequest ? finite(lastRequest.hit_rate) : null,
			drafts_offered: lastRequest ? finite(lastRequest.drafts_offered) : finite(lastTimings.draft_n),
			drafts_accepted: lastRequest ? finite(lastRequest.drafts_accepted) : finite(lastTimings.draft_n_accepted),
			pcie_share: lastRequest ? finite(lastRequest.pcie_share) : null,
		},
		engine: {
			quant: engine.quant ?? null,
			context: finite(engine.context),
			max_context: finite(engine.max_context),
			spec: finite(engine.spec),
			batch_slots: finite(engine.batch_slots),
			batch_slots_asked: finite(engine.batch_slots_asked),
			batch_slots_granted: finite(engine.batch_slots_granted),
			kv_resident: finite(engine.kv_resident),
			elastic_kv_ceiling: finite(engine.elastic_kv_ceiling),
			expert_cache_mib: finite(engine.expert_cache_mib),
			expert_slots: finite(engine.expert_slots),
			expert_total: finite(engine.expert_total),
			vram_free_mib: finite(engine.vram_free_mib),
			ram_experts_mib: finite(engine.ram_experts_mib),
			conversation_cache_mib: finite(engine.conversation_cache_mib),
			pcie_frac: engine.pcie_frac ?? null,
			pool_workers: finite(engine.pool_workers),
			arena_mib: finite(engine.arena_mib),
		},
		conversation: {
			parked: finite(conversation.parked),
			bytes: finite(conversation.bytes),
			evictions: finite(conversation.evictions),
			restored: finite(conversation.restored),
		},
		totals: {
			requests: finite(totals.requests),
			prompt_tokens: finite(totals.prompt),
			reused_tokens: finite(totals.reused),
			written_tokens: finite(totals.written),
			prompt_ms: finite(totals.prompt_ms),
			decode_ms: finite(totals.decode_ms),
		},
		best: {
			decode_tps: finite(best.decode && best.decode.tok_s),
			prefill_tps: finite(best.prefill && best.prefill.tok_s),
		},
	};
}

function jsonResponse(body, status = 200) {
	return Response.json(body, {
		status,
		headers: { "cache-control": "no-store" },
	});
}

function apply(ctx) {
	ctx.effect(
		() =>
			ctx.connection.fetch.register({
				path: STATS_PATH,
				methods: ["GET"],
				requestBody: "buffered",
				fetch: async () => {
					try {
						return jsonResponse(await readStats());
					} catch (error) {
						return jsonResponse({ ok: false, available: false, error: error instanceof Error ? error.message : String(error) });
					}
				},
			}),
		"mobile-shell: qwen service stats",
	);
}

export { apply, inject, name };

/** Exposed for smoke tests (without registering routes). */
export const internals = { readStats, STATS_PATH };
