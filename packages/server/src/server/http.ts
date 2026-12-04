import { ModelTasks } from "../models/tasks.js";
import type { PluginManager } from "../plugins/manager.js";
import { mountPlugins } from "./plugins.js";
import express, { type NextFunction, type Request, type RequestHandler, type Response } from "express";
import type { Server } from "node:http";
import { WebSocketServer } from "ws";
import { StorageError } from "@infinite-canvas/shared/storage-data";
import type { FsStorage } from "../storage/fs-storage.js";
import { mountStorage, watchStorage } from "./storage.js";
import { mountModels } from "./models.js";
import { requestSignal } from "./request-signal.js";
import { mountNetwork } from "./network.js";
import { mountWorkspaceConfig } from "./workspace-config.js";
import { mountCloud } from "../cloud/index.js";
import { userFromRequest, userIdFromCookieHeader } from "../cloud/auth.js";
import type { CloudStore } from "../cloud/store.js";
import type { ModelChannel as CloudChannel } from "@infinite-canvas/shared/channels";
import { pipeline } from "node:stream/promises";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

import { AGENT_PROTOCOL_VERSION, CanvasSession } from "../canvas/session.js";
import { type ServerConfig } from "../config.js";
import { logger } from "../utils/logger.js";
import { createCanvasMcpServer } from "./mcp.js";
import { canvasToolError } from "@infinite-canvas/shared/canvas/tools/errors";

export function createCanvasHttpApp(config: ServerConfig, session: CanvasSession, options?: { storage: FsStorage; storageFor: (userId?: string) => Promise<FsStorage>; tasks?: ModelTasks; web?: RequestHandler; plugins?: PluginManager; cloud?: CloudStore; allowedHosts?: string[] }) {
    const app = express();
    app.disable("x-powered-by");
    // 只有明确配置在代理（nginx / Cloudflare）后面时才信任转发头，否则攻击者可伪造 X-Forwarded-For 绕过限流。
    const trustProxy = String(process.env.CANVAS_TRUST_PROXY ?? "").trim();
    app.set("trust proxy", trustProxy === "1" || trustProxy.toLowerCase() === "true" ? 1 : /^\d+$/.test(trustProxy) ? Number(trustProxy) : false);
    const allowedHosts = options?.allowedHosts ?? ["127.0.0.1", "localhost", "[::1]"];
    app.use((req, res, next) => {
        if (allowedHosts.length && !allowedHosts.includes(req.hostname)) return void res.sendStatus(403);
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("X-Frame-Options", "DENY");
        res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
        res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
        // 认证接口的请求体很小，提前拒绝大包，避免未登录状态下的 JSON 解析 DoS。
        if (/^\/api\/auth(?:\/|$)/i.test(req.path) && Number(req.headers["content-length"] || 0) > 64 * 1024) {
            return void res.status(413).json({ ok: false, error: "请求体过大" });
        }
        const origin = req.headers.origin;
        let sameOrigin = !origin;
        if (origin) {
            try { sameOrigin = new URL(origin).host === req.headers.host; } catch { sameOrigin = false; }
        }
        const storageRequest = /^\/api\/(?:archive|storage|storage-inspection|assets|models|channels|network|workspace-config|plugins|auth|me|credits|orders|packages|admin|cloud|history)(?:\/|$)/i.test(req.path);
        if (storageRequest && !sameOrigin) return void res.sendStatus(403);
        res.setHeader("Vary", "Origin");
        res.setHeader("Access-Control-Allow-Headers", "content-type,x-canvas-client-id,x-canvas-project-id,mcp-protocol-version,mcp-session-id");
        res.setHeader("Access-Control-Allow-Methods", "GET,POST,DELETE,OPTIONS");
        res.setHeader("Access-Control-Allow-Private-Network", "true");
        if (origin && sameOrigin && !storageRequest) res.setHeader("Access-Control-Allow-Origin", origin);
        if (req.method === "OPTIONS" && (req.headers["access-control-request-method"] || !/^\/api\/network\/sync\/?$/i.test(req.path))) return void res.sendStatus(204);
        const protectedRoute = storageRequest || /^\/(?:mcp|api\/tools(?:\/list)?)\/?$/i.test(req.path) || ["/canvas/state", "/canvas/activate", "/canvas/result"].includes(req.path) && req.method === "POST";
        if (protectedRoute && !sameOrigin) return void res.sendStatus(403);
        next();
    });
    const userIdOf = (req: Request) => options?.cloud ? userIdFromCookieHeader(options.cloud, req.headers.cookie) : undefined;
    // 多用户模式（云/数据库）下，除登录注册和对外 Key 接口外一律要求已登录，
    // 避免公网暴露时匿名访客读写 guest 工作区、操作画布会话或调用 MCP。
    if (options?.cloud) {
        const PUBLIC_API = new Set(["/api/cloud/status", "/api/packages", "/api/plans", "/api/orders/callback", "/api/image-tasks"]);
        const isProtectedApi = (path: string) => /^\/api(?:\/|$)/i.test(path) || path === "/mcp" || /^\/canvas\/(?:state|activate|result)$/i.test(path);
        app.use((req, res, next) => {
            // 只拦写操作：匿名访客需要读取工作区元数据才能渲染登录页/预览，
            // 但保存、生成、画布控制、MCP 等写操作必须登录。
            if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return next();
            const path = req.path;
            if (!isProtectedApi(path)) return next();
            if (path.startsWith("/api/auth/")) return next();
            if (PUBLIC_API.has(path) || path.startsWith("/v1/")) return next();
            if (userIdOf(req)) return next();
            res.status(401).json({ ok: false, error: "请先登录" });
        });
    }
    if (options) mountStorage(app, (req) => options.storageFor(userIdOf(req)), () => options.storage);
    if (options) mountNetwork(app);
    app.use(["/api/models", "/api/channels", "/api/workspace-config"], express.json({ limit: Infinity }));
    app.use(express.json({ limit: "30mb" }));
    if (options?.cloud) mountCloud(app, options.cloud);
    // 历史图片：本人或管理员可读；图片来自生成者自己的工作区。
    if (options?.cloud) {
        const cloudStore = options.cloud;
        app.get("/api/history/image/:id/:index", async (req, res) => {
            const viewer = userFromRequest(cloudStore, req);
            if (!viewer) return void res.sendStatus(401);
            const record = cloudStore.generationById(req.params.id);
            if (!record) return void res.sendStatus(404);
            if (record.userId !== viewer.id && viewer.role !== "admin") return void res.sendStatus(403);
            const images = Array.isArray(record.images) ? record.images as { url?: string; collection?: string; key?: string }[] : [];
            const image = images[Number(req.params.index)];
            if (!image) return void res.sendStatus(404);
            if (image.url) return void res.redirect(image.url);
            if (!image.collection || !image.key) return void res.sendStatus(404);
            const storage = await options.storageFor(record.userId);
            const asset = await storage.openAsset(image.collection as "images" | "media", image.key)
                ?? await options.storage.openAsset(image.collection as "images" | "media", image.key);
            if (!asset) return void res.sendStatus(404);
            try {
                res.setHeader("Content-Type", asset.mime);
                res.setHeader("Cache-Control", "private, max-age=300");
                await pipeline(asset.handle.createReadStream({ start: 0 }), res);
            } finally { await asset.handle.close(); }
        });
    }
    if (options?.plugins) mountPlugins(app, options.plugins);
    if (options) mountModels(app, (req) => options.storageFor(userIdOf(req)), options.tasks ?? new ModelTasks(options.storage, options.cloud ? { channels: () => options.cloud!.channels<CloudChannel>() } : undefined), options.cloud);
    if (options) mountWorkspaceConfig(app, (req) => options.storageFor(userIdOf(req)));
    app.get("/health", (_req, res) => res.json(session.health()));
    app.get("/config", (_req, res) => res.json({ ok: true, protocolVersion: AGENT_PROTOCOL_VERSION, url: config.url, mcp: config.mcp }));
    app.post("/canvas/state", (req, res) => {
        session.updateState(req.query.clientId as string, req.body.snapshot, req.body.pluginTools === true);
        res.json({ ok: true });
    });
    app.post("/canvas/activate", (req, res) => {
        session.activateClient(req.query.clientId as string);
        res.json({ ok: true });
    });
    app.post("/canvas/result", (req, res) => {
        const ok = session.resolveResult(req.query.clientId as string, req.body);
        res.status(ok ? 200 : 409).json({ ok });
    });
    app.post("/api/tools/list", async (req, res) => {
        res.json({ ok: true, result: await session.listPluginTools(req.body.clientId, req.body.projectId, requestSignal(res)) });
    });
    app.post("/api/tools", async (req, res) => {
        res.json({ ok: true, result: await session.callTool(req.body.name, req.body.input, req.body.clientId, req.body.projectId, requestSignal(res)) });
    });
    app.post("/mcp", async (req, res) => {
        const targetClientId = req.headers["x-canvas-client-id"] as string | undefined;
        const projectId = req.headers["x-canvas-project-id"] as string | undefined;
        const connection = requestSignal(res);
        const server = createCanvasMcpServer(
            (name, input, clientId, requestedProjectId, signal) => session.callTool(name, input, targetClientId ?? clientId, projectId ?? requestedProjectId, signal ? AbortSignal.any([connection, signal]) : connection),
            signal => session.listPluginTools(targetClientId, projectId, AbortSignal.any([connection, signal])),
        );
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        res.on("close", () => { void transport.close(); void server.close(); });
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
    });
    app.get("/mcp", (_req, res) => res.sendStatus(405));
    app.delete("/mcp", (_req, res) => res.sendStatus(405));
    if (options?.web) {
        const web = options.web;
        app.use((req, res, next) => req.path === "/api" || req.path.startsWith("/api/") ? next() : web(req, res, next));
    }
    app.use((_req, res) => res.status(404).json({ ok: false, error: "该操作不存在。" }));
    app.use((error: Error, req: Request, res: Response, _next: NextFunction) => {
        logger.error("Canvas MCP request failed", { path: req.path, name: req.body?.name, clientId: req.body?.clientId, error });
        if (error instanceof StorageError) return void res.status(400).json({ ok: false, error: { code: error.code, message: error.message } });
        res.status(500).json({ ok: false, error: /^\/api\/(?:archive|storage|storage-inspection|assets)(?:\/|$)/i.test(req.path) ? { code: "STORAGE_UNAVAILABLE", message: new StorageError("STORAGE_UNAVAILABLE").message } : canvasToolError(error) });
    });
    return app;
}

// 推送改用 WebSocket：浏览器对同一地址最多 6 个普通连接，长连接会让多开的页面卡住，WebSocket 不占这部分名额。
export function mountEventSockets(http: Server, session: CanvasSession, options: { storageFor: (userId?: string) => Promise<FsStorage>; allowedHosts: string[]; cloud?: CloudStore }) {
    const sockets = new WebSocketServer({ noServer: true });
    http.on("upgrade", (req, socket, head) => {
        const url = new URL(req.url!, "http://127.0.0.1");
        if (url.pathname !== "/events" && url.pathname !== "/api/storage/events") return;
        // WebSocket 不受浏览器跨域限制，只接受允许的 Host 和同源页面。
        const hostname = new URL(`http://${req.headers.host}`).hostname;
        if (options.allowedHosts.length && !options.allowedHosts.includes(hostname)) return void socket.destroy();
        try { if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) return void socket.destroy(); }
        catch { return void socket.destroy(); }
        // 存储监听会读用户数据，必须登录；/events 只是画布事件推送，匿名也需要建立连接才能渲染登录页。
        if (url.pathname === "/api/storage/events" && options.cloud && !userIdFromCookieHeader(options.cloud, req.headers.cookie)) return void socket.destroy();
        sockets.handleUpgrade(req, socket, head, (client) => {
            if (url.pathname === "/api/storage/events") {
                const userId = options.cloud ? userIdFromCookieHeader(options.cloud, req.headers.cookie) : undefined;
                void options.storageFor(userId).then((storage) => watchStorage(client, storage)).catch(() => client.close());
                return;
            }
            const clientId = url.searchParams.get("clientId");
            if (!clientId) return void client.close(1008);
            session.openEvents(clientId, client);
        });
    });
}
