import type { Express } from "express";
import { randomBytes } from "node:crypto";
import { logger } from "../utils/logger.js";
import { createAdminRouter } from "./admin.js";
import { createApiRouter } from "./api.js";
import { createAuthRouter, hashPassword, requireAdmin, requireAuth } from "./auth.js";
import { createOrdersRouter, epayConfigured } from "./orders.js";
import type { CloudStore } from "./store.js";

type GenerationImage = { collection?: string; key?: string; mimeType?: string; url?: string };

function publicGeneration(record: { id: string; model: string; prompt: string; count: number; cost: number; createdAt: number; email?: string; images: unknown }) {
    const images = (Array.isArray(record.images) ? record.images : []) as GenerationImage[];
    return {
        id: record.id, model: record.model, prompt: record.prompt, count: record.count, cost: record.cost,
        createdAt: record.createdAt, email: record.email,
        images: images.map((image, index) => ({ url: image.url ?? `/api/history/image/${record.id}/${index}` })).filter((image) => image.url),
    };
}

export function mountCloud(app: Express, store: CloudStore) {
    app.use("/api/auth", createAuthRouter(store));
    app.use(createApiRouter(store));
    app.use("/api", createOrdersRouter(store));
    app.use("/api/admin", createAdminRouter(store));
    // 生成历史：普通用户只看自己的，管理员可以看全站。
    app.get("/api/history", requireAuth(store), (_req, res) => {
        const user = res.locals.user as { id: string };
        res.json({ ok: true, records: store.listGenerations(user.id).map(publicGeneration) });
    });
    app.get("/api/admin/history", requireAdmin(store), (_req, res) => {
        res.json({ ok: true, records: store.listAllGenerations().map(publicGeneration) });
    });
    app.get("/api/cloud/status", (_req, res) => {
        res.json({
            ok: true,
            registrationOpen: store.setting("registration_open", "1") === "1",
            epay: epayConfigured(store),
            users: store.countUsers(),
        });
    });
}

/** 首次启动时创建管理员账号；密码优先取环境变量，否则随机生成并打印到控制台。 */
export function ensureAdmin(store: CloudStore) {
    if (store.countUsers() > 0) return;
    const email = (process.env.CANVAS_ADMIN_EMAIL ?? "admin@qq.com").toLowerCase();
    const password = process.env.CANVAS_ADMIN_PASSWORD ?? randomBytes(9).toString("base64url");
    store.createUser({ email, passwordHash: hashPassword(password), role: "admin" });
    logger.warn(`[cloud] 已创建管理员账号 ${email}，初始密码：${password}（请登录后尽快修改）`);
    if (!process.env.CANVAS_ADMIN_PASSWORD) {
        console.warn(`\n[cloud] 管理员账号：${email}\n[cloud] 初始密码：${password}\n[cloud] 可通过 CANVAS_ADMIN_EMAIL / CANVAS_ADMIN_PASSWORD 环境变量指定。\n`);
    }
}
