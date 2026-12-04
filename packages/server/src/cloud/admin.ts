import express from "express";
import { requireAdmin } from "./auth.js";
import { mailSettings, sendTestMail } from "./mailer.js";
import type { CloudStore, UserRole } from "./store.js";

export function createAdminRouter(store: CloudStore) {
    const router = express.Router();
    router.use(requireAdmin(store));

    router.get("/users", (_req, res) => {
        res.json({
            ok: true,
            users: store.listUsers().map((user) => ({
                id: user.id, email: user.email, role: user.role, status: user.status,
                createdAt: user.createdAt, lastLoginAt: user.lastLoginAt, balance: store.balance(user.id),
            })),
        });
    });

    router.patch("/users/:id", (req, res) => {
        const actor = res.locals.user as { id: string };
        const target = store.userById(req.params.id);
        if (!target) return void res.status(404).json({ ok: false, error: "用户不存在" });
        const role = req.body?.role as UserRole | undefined;
        const status = req.body?.status as "active" | "banned" | undefined;
        if (target.id === actor.id && role && role !== "admin") return void res.status(400).json({ ok: false, error: "不能取消自己的管理员权限" });
        if (role === "admin" || role === "user") {
            store.setUserRole(String(target.id), role);
            store.audit(actor.id, "user-role", String(target.email), role);
        }
        if (status === "active" || status === "banned") {
            store.setUserStatus(String(target.id), status);
            if (status === "banned") store.deleteUserSessions(String(target.id));
            store.audit(actor.id, "user-status", String(target.email), status);
        }
        res.json({ ok: true });
    });

    router.post("/users/:id/credits", (req, res) => {
        const actor = res.locals.user as { id: string };
        const target = store.userById(req.params.id);
        if (!target) return void res.status(404).json({ ok: false, error: "用户不存在" });
        const delta = Math.trunc(Number(req.body?.delta ?? 0));
        const memo = String(req.body?.memo ?? "").trim();
        if (!delta) return void res.status(400).json({ ok: false, error: "调整值不能为 0" });
        if (!memo) return void res.status(400).json({ ok: false, error: "请填写调整原因" });
        const balance = store.addCredits({ userId: String(target.id), delta, type: "admin", memo, operatorId: actor.id });
        store.audit(actor.id, "credits-adjust", String(target.email), `${delta > 0 ? "+" : ""}${delta} ${memo}`);
        res.json({ ok: true, balance });
    });

    router.get("/orders", (_req, res) => {
        res.json({
            ok: true,
            orders: store.listOrders().map((order) => ({
                id: String(order.id), outTradeNo: String(order.out_trade_no), email: String(order.email ?? ""),
                amountFen: Number(order.amount_fen), credits: Number(order.credits), status: String(order.status),
                paidAt: order.paid_at ?? null, createdAt: Number(order.created_at),
            })),
        });
    });

    router.get("/ledger", (req, res) => {
        const userId = String(req.query.userId ?? "");
        if (!userId) return void res.status(400).json({ ok: false, error: "缺少 userId" });
        res.json({ ok: true, entries: store.ledger(userId, 200), balance: store.balance(userId) });
    });

    router.get("/settings", (_req, res) => {
        const mail = mailSettings(store);
        res.json({
            ok: true,
            settings: {
                registrationOpen: store.setting("registration_open", "1") === "1",
                signupCredits: Number(store.setting("signup_credits", "0")) || 0,
                packages: store.packages(),
                mail: { host: mail.host, port: mail.port, user: mail.user, from: mail.from, hasPass: Boolean(mail.pass) },
                payment: {
                    gateway: store.setting("epay_gateway") || process.env.EPAY_GATEWAY || "",
                    pid: store.setting("epay_pid") || process.env.EPAY_PID || "",
                    hasKey: Boolean(store.setting("epay_key") || process.env.EPAY_KEY),
                },
            },
        });
    });

    router.patch("/settings", (req, res) => {
        const actor = res.locals.user as { id: string };
        const body = req.body ?? {};
        if (typeof body.registrationOpen === "boolean") store.setSetting("registration_open", body.registrationOpen ? "1" : "0");
        if (body.signupCredits !== undefined) store.setSetting("signup_credits", String(Math.max(0, Math.trunc(Number(body.signupCredits) || 0))));
        if (Array.isArray(body.packages)) {
            const packages = body.packages
                .map((item: { id?: string; label?: string; amountFen?: number; credits?: number }) => ({
                    id: String(item.id ?? "").slice(0, 32),
                    label: String(item.label ?? "").slice(0, 32),
                    amountFen: Math.max(1, Math.trunc(Number(item.amountFen) || 0)),
                    credits: Math.max(1, Math.trunc(Number(item.credits) || 0)),
                }))
                .filter((item: { id: string; label: string }) => item.id && item.label);
            store.setSetting("packages", JSON.stringify(packages));
        }
        if (body.mail && typeof body.mail === "object") {
            const mail = body.mail as Record<string, unknown>;
            if (mail.host !== undefined) store.setSetting("smtp_host", String(mail.host).trim());
            if (mail.port !== undefined) store.setSetting("smtp_port", String(Math.trunc(Number(mail.port) || 465)));
            if (mail.user !== undefined) store.setSetting("smtp_user", String(mail.user).trim());
            if (mail.from !== undefined) store.setSetting("smtp_from", String(mail.from).trim());
            if (typeof mail.pass === "string" && mail.pass.trim()) store.setSetting("smtp_pass", mail.pass.trim());
        }
        if (body.payment && typeof body.payment === "object") {
            const payment = body.payment as Record<string, unknown>;
            if (payment.gateway !== undefined) store.setSetting("epay_gateway", String(payment.gateway).trim());
            if (payment.pid !== undefined) store.setSetting("epay_pid", String(payment.pid).trim());
            if (payment.type !== undefined) store.setSetting("epay_type", String(payment.type).trim() || "alipay");
            if (payment.notifyUrl !== undefined) store.setSetting("epay_notify_url", String(payment.notifyUrl).trim());
            if (payment.returnUrl !== undefined) store.setSetting("epay_return_url", String(payment.returnUrl).trim());
            if (typeof payment.key === "string" && payment.key.trim()) store.setSetting("epay_key", payment.key.trim());
        }
        store.audit(actor.id, "settings-update");
        res.json({ ok: true });
    });

    router.post("/mail-test", async (req, res) => {
        const to = String(req.body?.to ?? "").trim();
        if (!to) return void res.status(400).json({ ok: false, error: "请填写收件邮箱" });
        try {
            await sendTestMail(to, mailSettings(store));
            res.json({ ok: true });
        } catch (error) {
            res.status(400).json({ ok: false, error: error instanceof Error ? error.message : "发送失败" });
        }
    });

    router.get("/stats", (_req, res) => {
        const users = store.countUsers();
        res.json({ ok: true, users });
    });

    return router;
}
