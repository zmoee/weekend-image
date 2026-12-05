import { createHash, randomInt } from "node:crypto";
import express from "express";
import { logger } from "../utils/logger.js";
import { requireAdmin, requireAuth } from "./auth.js";
import type { CloudStore } from "./store.js";

type EpayConfig = { gateway: string; pid: string; key: string; type: string; notifyUrl: string; returnUrl: string };
type SettingsReader = { setting: (key: string, fallback?: string) => string };

/** 未支付订单的有效期：15 分钟。 */
export const ORDER_TTL_MS = 15 * 60 * 1000;

/** 支付回调/返回地址使用配置的公开域名，避免被伪造的 Host 头带偏。 */
function publicOrigin(req: express.Request) {
    const configured = String(process.env.CANVAS_PUBLIC_URL ?? "").trim().replace(/\/+$/, "");
    return configured || `${req.protocol}://${req.get("host")}`;
}

/** 优先读后台配置，未配置时回退到环境变量。 */
function epay(store?: SettingsReader): EpayConfig {
    const read = (key: string, env: string) => (store?.setting(key) || process.env[env] || "").trim();
    return {
        gateway: read("epay_gateway", "EPAY_GATEWAY").replace(/\/+$/, ""),
        pid: read("epay_pid", "EPAY_PID"),
        key: read("epay_key", "EPAY_KEY"),
        type: read("epay_type", "EPAY_TYPE") || "alipay",
        notifyUrl: read("epay_notify_url", "EPAY_NOTIFY_URL"),
        returnUrl: read("epay_return_url", "EPAY_RETURN_URL"),
    };
}

export function epayConfigured(store?: SettingsReader) {
    const config = epay(store);
    return Boolean(config.gateway && config.pid && config.key);
}

function sign(params: Record<string, string>, key: string) {
    const sorted = Object.keys(params).filter((name) => name !== "sign" && name !== "sign_type" && params[name] !== "").sort();
    const text = sorted.map((name) => `${name}=${params[name]}`).join("&");
    return createHash("md5").update(`${text}${key}`).digest("hex");
}

function verify(params: Record<string, string>, key: string) {
    const given = String(params.sign ?? "").toLowerCase();
    return Boolean(given) && sign(params, key) === given;
}

/** 生成/重建收银台地址（继续支付时复用同一订单号）。 */
function buildPayUrl(store: CloudStore, order: Record<string, unknown>, method: string, origin: string) {
    const config = epay(store);
    // 反向代理/内网穿透下 req.protocol 可能是 http，优先使用后台配置的对外回调地址。
    const notifyUrl = config.notifyUrl || `${origin}/api/orders/callback`;
    const returnUrl = config.returnUrl || `${origin}/`;
    const params: Record<string, string> = {
        pid: config.pid,
        type: method,
        out_trade_no: String(order.out_trade_no),
        notify_url: notifyUrl,
        return_url: returnUrl,
        name: `无限画布充值 ¥${(Number(order.amount_fen) / 100).toFixed(2)}`,
        money: (Number(order.amount_fen) / 100).toFixed(2),
        sign_type: "MD5",
    };
    params.sign = sign(params, config.key);
    return `${config.gateway}/submit.php?${new URLSearchParams(params).toString()}`;
}

export function createOrdersRouter(store: CloudStore) {
    const router = express.Router();
    const auth = requireAuth(store);

    router.get("/packages", (_req, res) => {
        res.json({ ok: true, packages: store.packages(), configured: epayConfigured(store) });
    });

    // 套餐列表（公开），价格按分存储。
    router.get("/plans", (_req, res) => {
        res.json({ ok: true, plans: store.plans().map(publicPlan) });
    });

    // 当前有效订阅与今日用量。
    router.get("/subscriptions", auth, (req, res) => {
        const user = res.locals.user as { id: string };
        res.json({ ok: true, subscription: store.subscriptionOverview(user.id) });
    });

    // 换套餐报价：新开 / 续费 / 升级补差价 / 不可降级。
    router.get("/plans/quote", auth, (req, res) => {
        const user = res.locals.user as { id: string };
        const planId = String(req.query.planId ?? "");
        const quote = planId ? store.planQuote(user.id, planId) : null;
        if (!quote) return void res.status(400).json({ ok: false, error: "套餐不存在" });
        res.json({ ok: true, quote });
    });

    router.post("/orders", auth, (req, res) => {
        const user = res.locals.user as { id: string };
        // 套餐下单优先；其次是自定义金额（1 元 = 100 积分），最后兼容旧的 packageId。
        const plan = String(req.body?.planId ?? "") ? store.planById(String(req.body.planId)) : undefined;
        const amountYuan = Math.trunc(Number(req.body?.amountYuan ?? 0));
        let target: { id: string; label: string; amountFen: number; credits: number; kind: "credits" | "plan"; planId?: string } | undefined;
        if (plan) {
            if (!Number(plan.active)) return void res.status(400).json({ ok: false, error: "该套餐已下架" });
            const quote = store.planQuote(user.id, String(plan.id));
            if (!quote) return void res.status(400).json({ ok: false, error: "套餐不存在" });
            if (quote.mode === "downgrade") return void res.status(400).json({ ok: false, error: "当前套餐等级更高，不支持降级，到期后可重新选择" });
            target = { id: String(plan.id), label: String(plan.name), amountFen: quote.amountFen, credits: 0, kind: "plan", planId: String(plan.id) };
        } else if (amountYuan > 0) {
            if (amountYuan < 1 || amountYuan > 10000) return void res.status(400).json({ ok: false, error: "充值金额需在 1-10000 元之间" });
            target = { id: `amount-${amountYuan}`, label: `${amountYuan} 元`, amountFen: amountYuan * 100, credits: amountYuan * 100, kind: "credits" };
        } else {
            const packageId = String(req.body?.packageId ?? "");
            const found = store.packages().find((item) => item.id === packageId);
            if (found) target = { ...found, kind: "credits" };
        }
        if (!target) return void res.status(400).json({ ok: false, error: "套餐不存在" });
        if (!epayConfigured(store)) return void res.status(503).json({ ok: false, error: "支付暂未开通，请稍后再试" });
        // 15 分钟未支付的旧订单自动关闭；仍有效则先让用户处理，避免重复下单。
        store.expirePendingOrders(user.id, Date.now() - ORDER_TTL_MS);
        const pending = store.pendingOrderForUser(user.id);
        if (pending) {
            return void res.status(409).json({
                ok: false,
                code: "ORDER_PENDING",
                error: "有未支付的订单，请先继续支付或取消订单",
                order: publicOrder(pending),
            });
        }
        const outTradeNo = `IC${Date.now()}${String(randomInt(0, 10000)).padStart(4, "0")}`;
        store.createOrder({ userId: user.id, outTradeNo, amountFen: target.amountFen, credits: target.credits, kind: target.kind, planId: target.planId });
        const order = store.orderByTradeNo(outTradeNo)!;
        // 支付方式由用户在页面上选，回调地址按当前访问域名自动生成，无需手填。
        const method = ["alipay", "wxpay"].includes(String(req.body?.method)) ? String(req.body.method) : "alipay";
        const origin = publicOrigin(req);
        res.json({ ok: true, order: publicOrder(order), payUrl: buildPayUrl(store, order, method, origin) });
    });

    // 继续支付：用原订单号重新签名生成收银台地址。
    router.post("/orders/:outTradeNo/pay", auth, (req, res) => {
        const user = res.locals.user as { id: string };
        const order = store.orderByTradeNo(String(req.params.outTradeNo));
        if (!order || order.user_id !== user.id) return void res.status(404).json({ ok: false, error: "订单不存在" });
        if (order.status !== "pending") return void res.status(409).json({ ok: false, code: "ORDER_NOT_PENDING", error: "该订单已不可支付" });
        if (Number(order.created_at) + ORDER_TTL_MS <= Date.now()) {
            store.closeOrder(String(order.out_trade_no));
            return void res.status(409).json({ ok: false, code: "ORDER_EXPIRED", error: "订单已超过 15 分钟，请重新下单" });
        }
        if (!epayConfigured(store)) return void res.status(503).json({ ok: false, error: "充值暂未开通，请稍后再试" });
        const method = ["alipay", "wxpay"].includes(String(req.body?.method)) ? String(req.body.method) : "alipay";
        const origin = publicOrigin(req);
        res.json({ ok: true, order: publicOrder(order), payUrl: buildPayUrl(store, order, method, origin) });
    });

    // 取消未支付订单。
    router.post("/orders/:outTradeNo/cancel", auth, (req, res) => {
        const user = res.locals.user as { id: string };
        const order = store.orderByTradeNo(String(req.params.outTradeNo));
        if (!order || order.user_id !== user.id) return void res.status(404).json({ ok: false, error: "订单不存在" });
        const closed = order.status === "pending" ? store.closeOrder(String(order.out_trade_no)) : order;
        res.json({ ok: true, order: publicOrder(closed!) });
    });

    router.get("/orders", auth, (req, res) => {
        const user = res.locals.user as { id: string };
        store.expirePendingOrders(user.id, Date.now() - ORDER_TTL_MS);
        res.json({ ok: true, orders: store.userOrders(user.id).map(publicOrder) });
    });

    router.get("/orders/:outTradeNo", auth, (req, res) => {
        const user = res.locals.user as { id: string };
        const order = store.orderByTradeNo(String(req.params.outTradeNo));
        if (!order || order.user_id !== user.id) return void res.status(404).json({ ok: false, error: "订单不存在" });
        res.json({ ok: true, order: publicOrder(order) });
    });

    // 易支付异步回调：只认验签通过且金额一致的订单。
    router.post("/orders/callback", express.urlencoded({ extended: false }), express.json(), (req, res) => {
        const body = { ...(req.query as Record<string, string>), ...(req.body as Record<string, string>) };
        const config = epay(store);
        if (!epayConfigured(store) || !verify(body, config.key)) {
            logger.warn("[cloud] epay callback rejected: bad sign");
            return void res.status(400).send("fail");
        }
        const order = store.orderByTradeNo(String(body.out_trade_no ?? ""));
        if (!order) return void res.status(404).send("fail");
        const paidFen = Math.round(Number(body.money ?? 0) * 100);
        if (paidFen !== Number(order.amount_fen)) {
            logger.warn("[cloud] epay callback amount mismatch", { outTradeNo: order.out_trade_no, paidFen, expected: order.amount_fen });
            return void res.status(400).send("fail");
        }
        if (String(body.trade_status ?? "TRADE_SUCCESS") !== "TRADE_SUCCESS") return void res.send("success");
        store.markOrderPaid(String(order.out_trade_no), JSON.stringify(body));
        store.audit(null, "recharge-callback", String(order.out_trade_no), `¥${(paidFen / 100).toFixed(2)}`);
        res.send("success");
    });

    // 主动查单：回调丢失时由用户或管理端触发。
    router.post("/orders/:outTradeNo/sync", auth, async (req, res) => {
        const user = res.locals.user as { id: string };
        const order = store.orderByTradeNo(String(req.params.outTradeNo));
        if (!order || order.user_id !== user.id) return void res.status(404).json({ ok: false, error: "订单不存在" });
        if (order.status !== "pending") return void res.json({ ok: true, order: publicOrder(order) });
        const config = epay(store);
        if (!epayConfigured(store)) return void res.json({ ok: true, order: publicOrder(order), synced: false });
        try {
            const url = `${config.gateway}/api.php?act=order&pid=${encodeURIComponent(config.pid)}&key=${encodeURIComponent(config.key)}&out_trade_no=${encodeURIComponent(String(order.out_trade_no))}`;
            const response = await fetch(url);
            const payload = await response.json() as { code?: number | string; status?: number | string; money?: string };
            if (Number(payload.code ?? 0) === 1 && Number(payload.status ?? 0) === 1) {
                store.markOrderPaid(String(order.out_trade_no), JSON.stringify(payload));
            }
        } catch (error) {
            logger.warn("[cloud] epay sync failed", { error });
        }
        res.json({ ok: true, order: publicOrder(store.orderByTradeNo(String(order.out_trade_no))!), synced: true });
    });

    router.get("/credits", auth, (req, res) => {
        const user = res.locals.user as { id: string };
        store.grantDuePlanCredits(user.id);
        res.json({ ok: true, balance: store.balance(user.id), entries: store.ledger(user.id, 100) });
    });

    // 个人中心概览：余额、累计生成、累计充值。
    router.get("/profile/stats", auth, (req, res) => {
        const user = res.locals.user as { id: string };
        const recharge = store.rechargeStats(user.id);
        const generations = store.generationStats(user.id);
        res.json({ ok: true, balance: store.balance(user.id), recharge, generations });
    });

    router.post("/admin/orders/:id/complete", requireAdmin(store), (req, res) => {
        const actor = res.locals.user as { id: string };
        const order = store.orderById(String(req.params.id));
        if (!order) return void res.status(404).json({ ok: false, error: "订单不存在" });
        if (order.status === "paid") return void res.json({ ok: true, order: publicOrder(order) });
        const paid = store.markOrderPaid(String(order.out_trade_no), JSON.stringify({ manual: true, by: actor.id }));
        store.audit(actor.id, "order-complete", String(order.out_trade_no));
        res.json({ ok: true, order: publicOrder(paid!) });
    });

    return router;
}

function publicOrder(order: Record<string, unknown>) {
    return {
        id: String(order.id), outTradeNo: String(order.out_trade_no), amountFen: Number(order.amount_fen),
        credits: Number(order.credits), status: String(order.status), paidAt: order.paid_at ?? null, createdAt: Number(order.created_at),
        expiresAt: Number(order.created_at) + ORDER_TTL_MS,
        kind: String(order.kind ?? "credits"),
        planId: order.plan_id ? String(order.plan_id) : null,
        email: order.email ? String(order.email) : undefined,
    };
}

function publicPlan(plan: Record<string, unknown>) {
    return {
        id: String(plan.id), name: String(plan.name), priceFen: Number(plan.price_fen), days: Number(plan.days),
        dailyCredits: Number(plan.daily_credits), maxConcurrency: Number(plan.max_concurrency),
        note: plan.note ? String(plan.note) : "",
    };
}
