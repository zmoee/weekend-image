import { ModelTasks } from "./models/tasks.js";
import { PluginManager } from "./plugins/manager.js";
import { access } from "node:fs/promises";
import path from "node:path";
import { createServer, type Server } from "node:http";
import type { RequestHandler } from "express";
import type { ModelChannel } from "@infinite-canvas/shared/channels";
import { FsStorage } from "./storage/fs-storage.js";
import { CanvasSession } from "./canvas/session.js";
import { createCanvasHttpApp, mountEventSockets } from "./server/http.js";
import { createStaticWeb } from "./server/web.js";
import { CloudStore } from "./cloud/store.js";
import { ensureAdmin } from "./cloud/index.js";
import type { ServerConfig } from "./config.js";
import { logger } from "./utils/logger.js";

export type WebHost = { middleware: RequestHandler; close: () => Promise<void> };
export type LocalWeb = { directory: string } | { create: (http: Server) => Promise<WebHost> };

export async function startLocalServer(options: { dataDirectory: string; web: LocalWeb; port: number; skipThirdPartyPlugins?: boolean; mcp?: ServerConfig["mcp"] }) {
    if ("directory" in options.web) await access(path.join(options.web.directory, "index.html"));
    // 旧版单工作区：只给插件与任务队列使用；用户数据按账号分目录。
    const legacyStorage = await FsStorage.open(options.dataDirectory);
    const cloud = new CloudStore(path.join(options.dataDirectory, "cloud"));
    ensureAdmin(cloud);
    // 把旧工作区里唯一的渠道导入数据库，作为全站渠道。
    if (!cloud.channels<ModelChannel>().length) {
        const legacyChannels = await legacyStorage.read<ModelChannel[]>("privateChannels", "channels").catch(() => undefined);
        if (legacyChannels?.value?.length) cloud.setChannels(legacyChannels.value);
    }
    // 每个账号一个工作区目录；未登录（匿名浏览）落到 guest，保证数据互不可见。
    const usersRoot = path.join(options.dataDirectory, "users");
    const userStorages = new Map<string, Promise<FsStorage>>();
    const storageFor = (userId?: string) => {
        const key = userId ?? "guest";
        let pending = userStorages.get(key);
        if (!pending) {
            pending = FsStorage.open(path.join(usersRoot, key));
            userStorages.set(key, pending);
        }
        return pending;
    };
    // 默认只监听本机；Docker / 局域网部署通过 CANVAS_HOST=0.0.0.0 开放，此时不限制 Host（仍强制同源）。
    const host = process.env.CANVAS_HOST ?? "127.0.0.1";
    const allowedHosts = host === "127.0.0.1" || host === "localhost" ? ["127.0.0.1", "localhost", "[::1]"] : [];
    const plugins = new PluginManager(legacyStorage, options.skipThirdPartyPlugins);
    let tasks: ModelTasks | undefined;
    const config: ServerConfig = { url: `http://127.0.0.1:${options.port}`, mcp: options.mcp };
    const http = createServer();
    let web: WebHost | undefined;
    let stopping: Promise<void> | undefined;
    const close = () => stopping ??= (async () => {
        const closed = new Promise<void>((resolve) => http.close(() => resolve()));
        try {
            try {
                await tasks?.close();
            } finally {
                try {
                    await plugins.close();
                } finally {
                    const storages = await Promise.allSettled([...userStorages.values()]);
                    const results = await Promise.allSettled([legacyStorage.close(), web?.close(), ...storages.map((item) => item.status === "fulfilled" ? item.value.close() : Promise.resolve())]);
                    cloud.close();
                    for (const result of results) if (result.status === "rejected") throw result.reason;
                }
            }
        } finally {
            http.closeAllConnections();
            await closed;
        }
    })();
    try {
        tasks = new ModelTasks(legacyStorage, { channels: () => cloud.channels<ModelChannel>() });
        await tasks.ready;
        const middleware = "directory" in options.web ? createStaticWeb(options.web.directory) : (web = await options.web.create(http)).middleware;
        const session = new CanvasSession();
        http.on("request", createCanvasHttpApp(config, session, { storage: legacyStorage, storageFor, web: middleware, plugins, tasks, cloud, allowedHosts }));
        mountEventSockets(http, session, { storageFor, allowedHosts, cloud });
        await new Promise<void>((resolve, reject) => {
            http.once("error", reject);
            http.listen(options.port, host, () => { http.off("error", reject); resolve(); });
        });
        const displayHost = host === "0.0.0.0" ? "127.0.0.1" : host;
        config.url = `http://${displayHost}:${(http.address() as { port: number }).port}`;
    } catch (error) {
        try { await close(); } finally { throw error; }
    }
    return { url: config.url, close };
}
