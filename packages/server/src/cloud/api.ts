import express from "express";
import { randomUUID } from "node:crypto";
import type { ModelChannel } from "@infinite-canvas/shared/channels";
import { requireAuth } from "./auth.js";
import type { CloudStore } from "./store.js";
import { logger } from "../utils/logger.js";

type Job = {
    id: string;
    userId: string;
    status: "pending" | "succeeded" | "failed";
    createdAt: number;
    updatedAt: number;
    result?: unknown;
    error?: string;
};

/** 内存中的异步任务表；进程重启后未完成任务会丢失（对外接口文档注明）。 */
const jobs = new Map<string, Job>();
const idempotency = new Map<string, string>();
const MAX_JOBS = 200;
const MAX_ACTIVE_PER_USER = 3;

function pruneJobs() {
    const cutoff = Date.now() - 6 * 3600_000;
    for (const [id, job] of jobs) if (job.updatedAt < cutoff) jobs.delete(id);
    if (jobs.size > MAX_JOBS) {
        // 超额时优先丢弃最早完成的旧任务，保留仍在进行的。
        const finished = [...jobs.values()].filter((job) => job.status !== "pending").sort((a, b) => a.updatedAt - b.updatedAt);
        for (const job of finished) {
            if (jobs.size <= MAX_JOBS) break;
            jobs.delete(job.id);
        }
    }
    for (const [key, id] of idempotency) if (!jobs.has(id)) idempotency.delete(key);
}

/** 简单的按 Key 漏桶，防止单个 API Key 刷爆服务。 */
const buckets = new Map<string, { count: number; resetAt: number }>();
function allowRequest(userId: string, limit = 30, windowMs = 60_000) {
    const now = Date.now();
    if (buckets.size > 5000) {
        for (const [key, value] of buckets) if (value.resetAt <= now) buckets.delete(key);
    }
    const bucket = buckets.get(userId);
    if (!bucket || now >= bucket.resetAt) { buckets.set(userId, { count: 1, resetAt: now + windowMs }); return true; }
    if (bucket.count >= limit) return false;
    bucket.count += 1;
    return true;
}

/** 异步任务只保留可下载 URL，丢掉几十 MB 的 base64，避免内存被打满。 */
function compactResult(payload: unknown) {
    const data = (payload as { data?: unknown[] } | null)?.data;
    if (!Array.isArray(data)) return payload;
    return {
        ...(payload as Record<string, unknown>),
        data: data.map((item) => {
            if (item && typeof item === "object" && (item as { url?: string }).url) {
                const { b64_json: _b64, ...rest } = item as Record<string, unknown>;
                return rest;
            }
            return item;
        }),
    };
}

function bearer(req: express.Request) {
    const header = String(req.headers.authorization ?? "");
    return header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
}

/** 找到提供该图片模型的渠道与分组。 */
function findImageModel(store: CloudStore, modelName: string) {
    const channels = store.channels<ModelChannel>();
    for (const channel of channels) {
        for (const group of channel.groups ?? []) {
            const model = group.models?.find((item) => item.name === modelName && item.capability === "image");
            if (model && channel.baseUrl && group.apiKey) return { channel, group, model };
        }
    }
    return null;
}

function clampCount(value: unknown) {
    const count = Math.trunc(Number(value));
    return Number.isFinite(count) ? Math.min(10, Math.max(1, count)) : 1;
}

type GenerateInput = { model: string; prompt: string; count: number; size?: string; quality?: string; responseFormat?: string };

type GenerateOutput = { payload: unknown; produced: number };

async function requestUpstream(target: NonNullable<ReturnType<typeof findImageModel>>, body: GenerateInput): Promise<GenerateOutput> {
    const base = String(target.channel.baseUrl).replace(/\/+$/, "");
    const response = await fetch(`${base}/v1/images/generations`, {
        method: "POST",
        headers: { Authorization: `Bearer ${target.group.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
            model: body.model,
            prompt: body.prompt,
            n: body.count,
            ...(body.size ? { size: body.size } : {}),
            ...(body.quality ? { quality: body.quality } : {}),
            ...(body.responseFormat ? { response_format: body.responseFormat } : {}),
        }),
    });
    const text = await response.text();
    let payload: unknown = text;
    try { payload = JSON.parse(text); } catch { /* 非 JSON 原样返回 */ }
    if (!response.ok) {
        const message = typeof payload === "object" && payload && "error" in payload ? JSON.stringify((payload as { error?: unknown }).error) : String(payload).slice(0, 300);
        throw new Error(`上游生图失败：${message}`);
    }
    const data = (payload as { data?: unknown[] })?.data;
    return { payload, produced: Array.isArray(data) && data.length ? data.length : body.count };
}

async function runGeneration(store: CloudStore, userId: string, body: GenerateInput, ref: string): Promise<GenerateOutput> {
    const target = findImageModel(store, body.model);
    if (!target) throw new Error(`模型 ${body.model} 未配置或不可用`);
    const price = Math.max(0, Math.trunc(Number(target.model.pricePerImage) ?? 0));
    const cost = price * body.count;
    if (cost > 0) {
        store.grantDuePlanCredits(userId);
        if (!store.holdCredits({ userId, amount: cost, ref })) throw Object.assign(new Error("积分不足，请先充值"), { status: 402 });
    }
    try {
        const output = await requestUpstream(target, body);
        if (price > 0) store.settleHold(ref, Math.min(cost, output.produced * price), `${body.model} × ${output.produced} 张`);
        return output;
    } catch (error) {
        if (cost > 0) store.releaseHold(ref);
        throw error;
    }
}

export function createApiRouter(store: CloudStore) {
    const router = express.Router();
    const auth = requireAuth(store);

    // ---------- 个人中心：API Key 管理 ----------
    router.get("/api/api-key", auth, (req, res) => {
        const user = res.locals.user as { id: string };
        res.json({ ok: true, key: store.ensureApiKey(user.id) });
    });
    router.post("/api/api-key/regenerate", auth, (req, res) => {
        const user = res.locals.user as { id: string };
        res.json({ ok: true, key: store.regenerateApiKey(user.id) });
    });
    router.delete("/api/api-key", auth, (req, res) => {
        const user = res.locals.user as { id: string };
        store.revokeApiKey(user.id);
        res.json({ ok: true });
    });

    // ---------- 对外接口：图片生成 ----------
    router.post("/v1/images/generations", async (req, res) => {
        pruneJobs();
        const user = store.userByApiKey(bearer(req));
        if (!user) return void res.status(401).json({ error: { message: "API Key 无效或已失效", type: "invalid_request_error" } });
        if (!allowRequest(user.id)) return void res.status(429).json({ error: { message: "请求过于频繁，请稍后再试", type: "rate_limit_error" } });
        const body = req.body ?? {};
        const model = String(body.model ?? "");
        const prompt = String(body.prompt ?? "").trim();
        if (!model || !prompt) return void res.status(400).json({ error: { message: "model 与 prompt 必填", type: "invalid_request_error" } });
        const input: GenerateInput = {
            model, prompt,
            count: clampCount(body.n),
            size: body.size ? String(body.size) : undefined,
            quality: body.quality ? String(body.quality) : undefined,
            responseFormat: body.response_format ? String(body.response_format) : undefined,
        };
        const isAsync = body.async === true || body.async === "true";
        if (!isAsync) {
            const ref = `api:${user.id}:${randomUUID()}`;
            try {
                const output = await runGeneration(store, user.id, input, ref);
                return void res.json(output.payload);
            } catch (error) {
                const status = Number((error as { status?: number })?.status) || 502;
                return void res.status(status).json({ error: { message: (error as Error).message, type: "image_generation_error" } });
            }
        }
        const active = [...jobs.values()].filter((job) => job.userId === user.id && job.status === "pending").length;
        if (active >= MAX_ACTIVE_PER_USER) return void res.status(429).json({ error: { message: "同时进行的任务过多，请等待完成后再试", type: "rate_limit_error" } });
        if (jobs.size >= MAX_JOBS) return void res.status(429).json({ error: { message: "服务繁忙，请稍后再试", type: "rate_limit_error" } });
        const idempotencyKey = String(req.headers["idempotency-key"] ?? "");
        const dedupeKey = idempotencyKey ? `${user.id}:${idempotencyKey}` : "";
        if (dedupeKey && idempotency.get(dedupeKey)) {
            const existing = jobs.get(idempotency.get(dedupeKey)!);
            if (existing) return void res.status(202).json({ task_id: existing.id, status: existing.status });
        }
        const job: Job = { id: `api_gen_${randomUUID()}`, userId: user.id, status: "pending", createdAt: Date.now(), updatedAt: Date.now() };
        jobs.set(job.id, job);
        if (dedupeKey) idempotency.set(dedupeKey, job.id);
        res.status(202).json({ task_id: job.id, status: "pending" });
        void (async () => {
            try {
                const output = await runGeneration(store, user.id, input, `api:${user.id}:${job.id}`);
                Object.assign(job, { status: "succeeded", result: compactResult(output.payload), updatedAt: Date.now() });
            } catch (error) {
                logger.warn("[api] async image task failed", { error });
                Object.assign(job, { status: "failed", error: (error as Error).message, updatedAt: Date.now() });
            }
        })();
    });

    // ---------- 对外接口：参考图生图（multipart 原样转发） ----------
    router.post("/v1/images/edits", express.raw({ type: () => true, limit: "40mb" }), async (req, res) => {
        const user = store.userByApiKey(bearer(req));
        if (!user) return void res.status(401).json({ error: { message: "API Key 无效或已失效", type: "invalid_request_error" } });
        if (!allowRequest(user.id)) return void res.status(429).json({ error: { message: "请求过于频繁，请稍后再试", type: "rate_limit_error" } });
        const contentType = String(req.headers["content-type"] ?? "");
        if (!contentType.includes("multipart/form-data")) return void res.status(400).json({ error: { message: "请使用 multipart/form-data 上传参考图", type: "invalid_request_error" } });
        const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (!raw.length) return void res.status(400).json({ error: { message: "请求体为空", type: "invalid_request_error" } });
        // 从 multipart 里粗略读出 model，用于找渠道与计费单价。
        const head = raw.subarray(0, 200_000).toString("utf8");
        const model = /name="model"\r?\n\r?\n([^\r\n]+)/.exec(head)?.[1]?.trim() ?? "";
        if (!model) return void res.status(400).json({ error: { message: "缺少 model 字段", type: "invalid_request_error" } });
        const target = findImageModel(store, model);
        if (!target) return void res.status(400).json({ error: { message: `模型 ${model} 未配置或不可用`, type: "invalid_request_error" } });
        const price = Math.max(0, Math.trunc(Number(target.model.pricePerImage) ?? 0));
        const ref = `api:${user.id}:${randomUUID()}`;
        if (price > 0) {
            store.grantDuePlanCredits(user.id);
            if (!store.holdCredits({ userId: user.id, amount: price, ref })) return void res.status(402).json({ error: { message: "积分不足，请先充值", type: "invalid_request_error" } });
        }
        try {
            const base = String(target.channel.baseUrl).replace(/\/+$/, "");
            const upstream = await fetch(`${base}/v1/images/edits`, {
                method: "POST",
                headers: { Authorization: `Bearer ${target.group.apiKey}`, "Content-Type": contentType },
                body: new Uint8Array(raw),
            });
            const text = await upstream.text();
            let payload: unknown = text;
            try { payload = JSON.parse(text); } catch { /* 原样返回 */ }
            if (!upstream.ok) {
                if (price > 0) store.releaseHold(ref);
                return void res.status(upstream.status).json(payload);
            }
            if (price > 0) store.settleHold(ref, price, `${model} × 1 张（参考图）`);
            return void res.json(payload);
        } catch (error) {
            if (price > 0) store.releaseHold(ref);
            return void res.status(502).json({ error: { message: (error as Error).message, type: "image_edit_error" } });
        }
    });

    // ---------- 对外接口：查询异步任务 ----------
    router.get("/api/image-tasks", (req, res) => {
        pruneJobs();
        const user = store.userByApiKey(bearer(req));
        if (!user) return void res.status(401).json({ error: { message: "API Key 无效或已失效", type: "invalid_request_error" } });
        if (!allowRequest(user.id, 120)) return void res.status(429).json({ error: { message: "请求过于频繁，请稍后再试", type: "rate_limit_error" } });
        const id = String(req.query.id ?? "");
        const job = jobs.get(id);
        if (!job || job.userId !== user.id) return void res.status(404).json({ error: { message: "任务不存在", type: "invalid_request_error" } });
        res.json({
            id: job.id,
            status: job.status,
            created_at: job.createdAt,
            updated_at: job.updatedAt,
            ...(job.result !== undefined ? { result: job.result } : {}),
            ...(job.error ? { error: job.error } : {}),
        });
    });

    return router;
}
