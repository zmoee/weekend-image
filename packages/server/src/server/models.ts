import type { Express } from "express";
import { z } from "zod";
import { createParser } from "eventsource-parser";
import { fetchChannelModels } from "@infinite-canvas/model-runtime/channels";
import { buildModelApiUrl } from "@infinite-canvas/model-runtime/script";
import { channelsSchema, type ModelChannel } from "@infinite-canvas/shared/channels";
import { taskSubmissionSchema, localModelRequestSchema, modelErrorMessages, ModelExecutionError } from "@infinite-canvas/shared/model-http";
import type { ModelTask } from "@infinite-canvas/shared/model-http";
import { StorageError } from "@infinite-canvas/shared/storage-data";
import type { ModelCallUpstream } from "@infinite-canvas/shared/model-calls";
import { findChannelGroupIn, mergeChannelSecrets, publicChannels, saveChannels } from "../models/channels.js";
import { executeModel } from "../models/execute.js";
import type { FsStorage } from "../storage/fs-storage.js";
import { ModelTasks, modelErrorInfo } from "../models/tasks.js";
import { userFromRequest } from "../cloud/auth.js";
import type { CloudStore } from "../cloud/store.js";
import type { StorageResolver } from "./storage.js";

import { appendFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { requestSignal } from "./request-signal.js";

/** 模型失败的完整诊断只写私有日志；页面只收到错误码与模型服务返回的错误说明。 */
async function logModelFailure(storage: FsStorage, line: string) {
    try { await appendFile(path.join(storage.directory, "private", "model-diagnostics.log"), `${new Date().toISOString()} ${line.slice(0, 1000)}\n`, "utf8"); }
    catch { /* 诊断日志失败不影响请求 */ }
}

/** 管理员为生图模型配置的单价（积分/张）；未配置时不扣费。 */
function imageUnitPrice(channels: ModelChannel[], modelName: string) {
    for (const channel of channels) {
        for (const group of channel.groups) {
            const model = group.models.find((item) => item.name === modelName && item.capability === "image");
            if (model) return Math.max(0, Math.trunc(model.pricePerImage ?? 0));
        }
    }
    return 0;
}

function imageCountOf(result: unknown) {
    if (result && typeof result === "object") {
        const images = (result as { images?: unknown }).images;
        if (Array.isArray(images)) return images.length;
    }
    return 1;
}

/** 把生成结果整理成可入库的图片列表（本地资源或远程 URL）。 */
function recordableImages(result: unknown) {
    const list = Array.isArray(result) ? result : result && typeof result === "object" ? [result] : [];
    return list.flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        const entry = item as { collection?: string; key?: string; mimeType?: string; url?: string };
        if (entry.url) return [{ url: entry.url }];
        if (entry.collection && entry.key) return [{ collection: entry.collection, key: entry.key, mimeType: entry.mimeType }];
        return [];
    });
}

export function mountModels(app: Express, storageFor: StorageResolver, tasks: ModelTasks, cloud?: CloudStore) {
    // 任务式生成（画布等）同样要计费：提交时冻结，任务结束时按结果结算。
    const taskBilling = new Map<string, { userId: string; unitPrice: number; model: string; prompt: string; planned: number }>();
    const settleTaskBilling = (task: ModelTask) => {
        if (!cloud) return;
        const billing = taskBilling.get(task.taskId);
        if (!billing) return;
        const ref = `task:${task.taskId}`;
        if (task.status === "completed") {
            const produced = Math.max(0, Math.min(billing.planned, imageCountOf(task.result)));
            if (billing.unitPrice > 0) cloud.settleHold(ref, produced * billing.unitPrice, `${billing.model} × ${produced} 张`);
            const images = recordableImages(task.result);
            if (images.length) cloud.addGeneration({ userId: billing.userId, model: billing.model, prompt: billing.prompt, count: images.length, cost: images.length * billing.unitPrice, images });
        } else if (task.status === "failed" || task.status === "cancelled" || task.status === "interrupted") {
            cloud.releaseHold(ref);
        } else return;
        taskBilling.delete(task.taskId);
    };
    // 用户体系下渠道是全站配置（存数据库）；本地单用户模式仍读工作区私有配置。
    const channelsFor = async (req: Parameters<StorageResolver>[0]): Promise<ModelChannel[]> => {
        if (cloud) return cloud.channels<ModelChannel>();
        const storage = await storageFor(req);
        const saved = await storage.read<ModelChannel[]>("privateChannels", "channels");
        return saved?.value ?? [];
    };
    app.post("/api/models/task", async (req, res) => {
        const input = taskSubmissionSchema.safeParse(req.body);
        if (!input.success) return void res.status(400).json({ error: { code: "MODEL_CONFIG_MISSING" } });
        const user = cloud ? userFromRequest(cloud, req) : undefined;
        if (cloud && !user) return void res.status(401).json({ error: { code: "AUTH_REQUIRED", message: "请先登录" } });
        let holdRef: string | undefined;
        let unitPrice = 0;
        let planned = 1;
        if (cloud && user && input.data.request.action === "image") {
            const channels = await channelsFor(req);
            unitPrice = imageUnitPrice(channels, input.data.request.call.model);
            planned = Math.min(10, Math.max(1, Math.trunc(Number((input.data.request.options as Record<string, unknown> | undefined)?.count ?? 1)) || 1));
            const cost = unitPrice * planned;
            if (cost > 0) {
                // 套餐积分每天已发到余额，这里统一从余额冻结。
                cloud.grantDuePlanCredits(user.id);
                holdRef = `task:${input.data.taskId}`;
                if (!cloud.holdCredits({ userId: user.id, amount: cost, ref: holdRef })) {
                    return void res.status(402).json({ error: { code: "INSUFFICIENT_CREDITS", message: "积分不足，请先充值" } });
                }
                taskBilling.set(input.data.taskId, { userId: user.id, unitPrice, model: input.data.request.call.model, prompt: input.data.request.prompt ?? "", planned });
            }
        }
        try { res.status(202).json(await tasks.submit(input.data.taskId, input.data.request, input.data.target)); }
        catch (error) {
            if (cloud && holdRef) { cloud.releaseHold(holdRef); taskBilling.delete(input.data.taskId); }
            const info = modelErrorInfo(error);
            res.status(info.code === "MODEL_TASK_CONFLICT" ? 409 : 400).json({ error: info });
        }
    });
    app.post("/api/models/task/changes", async (req, res) => {
        const input = z.array(z.object({ taskId: z.string(), revision: z.string() })).nonempty().safeParse(req.body);
        if (!input.success) return void res.status(400).json({ error: { code: "MODEL_CONFIG_MISSING" } });
        const controller = new AbortController();
        const signal = AbortSignal.any([requestSignal(res), controller.signal]);
        try {
            const task = await Promise.race(input.data.map(({ taskId, revision }) => tasks.read(taskId, revision, signal)));
            settleTaskBilling(task);
            res.json(task);
        } catch (error) {
            if (!signal.aborted) res.status(503).json({ error: modelErrorInfo(error) });
        } finally {
            controller.abort();
        }
    });
    app.get("/api/models/task/:taskId", async (req, res) => {
        const signal = requestSignal(res);
        try {
            const task = await tasks.read(req.params.taskId, typeof req.query.after === "string" ? req.query.after : undefined, signal);
            settleTaskBilling(task);
            res.json(task);
        }
        catch (error) {
            if (signal.aborted) return;
            const info = modelErrorInfo(error);
            res.status(info.code === "MODEL_TASK_MISSING" ? 404 : 503).json({ error: info });
        }
    });
    app.post("/api/models/task/:taskId/resume", async (req, res) => {
        try { await tasks.resume(req.params.taskId); res.sendStatus(204); }
        catch (error) { res.status(400).json({ error: modelErrorInfo(error) }); }
    });
    app.post("/api/models/task/:taskId/cancel", async (req, res) => {
        await tasks.cancel(req.params.taskId);
        res.sendStatus(204);
    });
    app.get("/api/channels", async (req, res) => {
        const channels = await channelsFor(req);
        res.json(channels.length ? { channels: publicChannels(channels) } : null);
    });
    app.put("/api/channels", async (req, res) => {
        const input = z.object({ channels: channelsSchema, clientId: z.string() }).safeParse(req.body);
        if (!input.success) throw new StorageError("STORAGE_INVALID");
        if (cloud) {
            const user = userFromRequest(cloud, req);
            if (!user || user.role !== "admin") return void res.status(403).json({ error: { code: "AUTH_REQUIRED", message: "需要管理员权限" } });
            const value = mergeChannelSecrets(cloud.channels<ModelChannel>(), input.data.channels);
            cloud.setChannels(value);
            cloud.audit(user.id, "channels-save");
            return void res.json({ channels: publicChannels(value) });
        }
        res.json(await saveChannels(await storageFor(req), input.data.channels, input.data.clientId));
    });
    app.post("/api/channels/models", async (req, res) => {
        const input = z.object({ groupId: z.string(), format: z.enum(["openai", "gemini"]) }).safeParse(req.body);
        if (!input.success) return void res.sendStatus(400);
        const signal = requestSignal(res);
        try {
            const { channel, group } = findChannelGroupIn(await channelsFor(req), input.data.groupId);
            res.json(await fetchChannelModels(channel.baseUrl, group.apiKey, input.data.format, (url) => url, signal));
        } catch (error) {
            if (signal.aborted) return;
            if (error instanceof ModelExecutionError) return void res.status(502).json({ error: { code: error.code } });
            if (error instanceof Error && error.message === "MODEL_CONFIG_MISSING") return void res.status(400).json({ error: { code: "MODEL_CONFIG_MISSING" } });
            throw error instanceof StorageError ? error : new StorageError("STORAGE_UNAVAILABLE");
        }
    });
    app.post("/api/models/execute", async (req, res) => {
        const input = localModelRequestSchema.safeParse(req.body);
        if (!input.success || input.data.action === "video" || input.data.action === "video-query") return void res.status(400).json({ error: { code: "MODEL_CONFIG_MISSING" } });
        const user = cloud ? userFromRequest(cloud, req) : undefined;
        if (cloud && !user) return void res.status(401).json({ error: { code: "AUTH_REQUIRED", message: "请先登录" } });
        const storage = await storageFor(req);
        const channels = await channelsFor(req);
        // 生图按「模型单价 × 张数」先冻结积分，成功按实际张数结算，失败全额退回。
        let holdRef: string | undefined;
        let unitPrice = 0;
        let planned = 1;
        if (cloud && user && input.data.action === "image") {
            unitPrice = imageUnitPrice(channels, input.data.call.model);
            planned = Math.min(10, Math.max(1, Math.trunc(Number((input.data.options as Record<string, unknown> | undefined)?.count ?? 1)) || 1));
            const cost = unitPrice * planned;
            if (cost > 0) {
                holdRef = `gen:${user.id}:${randomUUID()}`;
                if (!cloud.holdCredits({ userId: user.id, amount: cost, ref: holdRef })) {
                    return void res.status(402).json({ error: { code: "INSUFFICIENT_CREDITS", message: "积分不足，请先充值" } });
                }
            }
        }
        const signal = requestSignal(res);
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", "X-Accel-Buffering": "no" });
        res.flushHeaders();
        const send = (event: unknown) => { if (!signal.aborted) res.write(`data: ${JSON.stringify(event)}\n\n`); };
        const upstream: ModelCallUpstream[] = [];
        const sendUpstream = () => { if (upstream.length) send({ type: "upstream", upstream }); };
        try {
            const result = await executeModel(storage, input.data, signal, (text) => send({ type: "text", text }), { onUpstream: (entry) => upstream.push(entry) }, channels);
            if (cloud && holdRef) {
                const produced = Math.max(0, Math.min(planned, imageCountOf(result)));
                cloud.settleHold(holdRef, produced * unitPrice, `${input.data.call.model} × ${produced} 张`);
            }
            if (cloud && user && input.data.action === "image") {
                const images = recordableImages(result);
                if (images.length) cloud.addGeneration({
                    userId: user.id, model: input.data.call.model, prompt: input.data.prompt ?? "",
                    count: images.length, cost: images.length * unitPrice, images,
                });
            }
            sendUpstream();
            send({ type: "result", result });
        } catch (error) {
            if (cloud && holdRef) cloud.releaseHold(holdRef);
            if (!signal.aborted) {
                sendUpstream();
                const detail = error instanceof Error ? error.message : String(error);
                console.error("[models] execute failed", input.data.action, input.data.call.model, detail);
                await logModelFailure(storage, `${input.data.action} ${input.data.call.model} ${detail}`);
                send({ type: "error", ...modelErrorInfo(error) });
            }
        } finally {
            res.end();
        }
    });
    app.post("/api/models/agent", async (req, res) => {
        const input = z.object({ groupId: z.string(), model: z.string(), protocol: z.enum(["responses", "chat-completions", "anthropic", "gemini"]), protocolHeaders: z.object({ "anthropic-version": z.string().optional(), "anthropic-beta": z.string().optional(), "openai-beta": z.string().optional() }), stream: z.boolean(), body: z.record(z.unknown()) }).safeParse(req.body);
        if (!input.success) return void res.sendStatus(400);
        const signal = requestSignal(res);
        const { groupId, model, protocol, stream, body } = input.data;
        const storage = await storageFor(req);
        const failure = { error: { type: "api_error", code: "MODEL_FAILED", message: modelErrorMessages.MODEL_FAILED } };
        try {
            const { channel, group } = findChannelGroupIn(await channelsFor(req), groupId);
            if (!group.apiKey || !group.models.some((item) => item.name === model && item.capability === "text")) throw new ModelExecutionError("MODEL_CONFIG_MISSING");
            const base = channel.baseUrl.replace(/\/+$/, "");
            const googleRoot = /\/v1(?:beta)?$/.test(base) ? base : `${base}/v1beta`;
            const url = protocol === "gemini" ? `${googleRoot}/models/${encodeURIComponent(model)}:${stream ? "streamGenerateContent?alt=sse" : "generateContent"}` : buildModelApiUrl(base, protocol === "responses" ? "/responses" : protocol === "anthropic" ? "/messages" : "/chat/completions");
            const headers = protocol === "gemini" ? { "x-goog-api-key": group.apiKey } : protocol === "anthropic" ? { "x-api-key": group.apiKey, "anthropic-version": "2023-06-01" } : { Authorization: `Bearer ${group.apiKey}` };
            const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers, ...input.data.protocolHeaders }, body: JSON.stringify(protocol === "gemini" ? body : { ...body, model }), signal });
            if (!response.ok) return void res.status(response.status).type(response.headers.get("content-type") ?? "application/json").send(await response.text());
            if (!response.headers.get("content-type")?.includes("text/event-stream")) {
                const data = await response.json();
                return void res.json(data);
            }
            res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", "X-Accel-Buffering": "no" });
            res.flushHeaders();
            const parser = createParser({ onEvent: (event) => {
                if (event.data === "[DONE]") { res.write("data: [DONE]\n\n"); return; }
                const data = JSON.parse(event.data);
                res.write(`${event.event ? `event: ${event.event}\n` : ""}data: ${JSON.stringify(data)}\n\n`);
            } });
            const decoder = new TextDecoder();
            const reader = response.body!.getReader();
            try {
                for (;;) {
                    const chunk = await reader.read();
                    if (chunk.done) break;
                    parser.feed(decoder.decode(chunk.value, { stream: true }));
                }
                parser.feed(decoder.decode());
                parser.reset({ consume: true });
            } finally { await reader.cancel(); reader.releaseLock(); }
            res.end();
        } catch (error) {
            if (signal.aborted) return;
            const detail = error instanceof Error ? `${error.message} ${String((error.cause as { code?: string } | undefined)?.code ?? "")}` : String(error);
            console.error("[models] agent failed", protocol, model, detail);
            await logModelFailure(storage, `agent ${protocol} ${model} ${detail}`);
            modelErrorInfo(error);
            if (res.headersSent) {
                const event = protocol === "anthropic" ? { type: "error", ...failure } : protocol === "gemini" ? { error: { code: 500, status: "INTERNAL", message: modelErrorMessages.MODEL_FAILED } } : { type: "error", ...failure };
                res.end(`event: error\ndata: ${JSON.stringify(event)}\n\n`);
            } else res.status(502).json(failure);
        }
    });
}
