import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
// node:sqlite 是 Node 内置模块，免原生编译，Docker 与本地都不用额外装依赖。
import { DatabaseSync } from "node:sqlite";

export type UserRole = "admin" | "user";
export type CloudUser = { id: string; email: string; role: UserRole; status: "active" | "banned"; createdAt: number; lastLoginAt: number | null };
export type CreditEntry = { id: string; userId: string; delta: number; type: string; balanceAfter: number; memo: string | null; ref: string | null; operatorId: string | null; createdAt: number };
export type CloudOrder = {
    id: string; userId: string; outTradeNo: string; provider: string; amountFen: number; credits: number;
    status: "pending" | "paid" | "closed" | "refunded"; paidAt: number | null; createdAt: number;
};

const SCHEMA = `
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user',
    status TEXT NOT NULL DEFAULT 'active',
    created_at INTEGER NOT NULL,
    last_login_at INTEGER
);
CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    user_agent TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS email_codes (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    purpose TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    used_at INTEGER,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_email_codes_email ON email_codes(email, purpose);
CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS credit_ledger (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    delta INTEGER NOT NULL,
    type TEXT NOT NULL,
    balance_after INTEGER NOT NULL,
    memo TEXT,
    ref TEXT,
    operator_id TEXT,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ledger_user ON credit_ledger(user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS credit_holds (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    amount INTEGER NOT NULL,
    ref TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'held',
    created_at INTEGER NOT NULL,
    settled_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_holds_user ON credit_holds(user_id, status);
CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    out_trade_no TEXT NOT NULL UNIQUE,
    provider TEXT NOT NULL DEFAULT 'epay',
    amount_fen INTEGER NOT NULL,
    credits INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    paid_at INTEGER,
    created_at INTEGER NOT NULL,
    raw TEXT
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS generations (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    model TEXT NOT NULL,
    prompt TEXT,
    count INTEGER NOT NULL,
    cost INTEGER NOT NULL,
    images TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_generations_user ON generations(user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS audit_logs (
    id TEXT PRIMARY KEY,
    actor_id TEXT,
    action TEXT NOT NULL,
    target TEXT,
    detail TEXT,
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS plans (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    price_fen INTEGER NOT NULL,
    days INTEGER NOT NULL DEFAULT 30,
    daily_credits INTEGER NOT NULL,
    max_concurrency INTEGER NOT NULL DEFAULT 2,
    note TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS subscriptions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    plan_id TEXT NOT NULL,
    plan_name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    daily_credits INTEGER NOT NULL,
    max_concurrency INTEGER NOT NULL,
    started_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    used_today INTEGER NOT NULL DEFAULT 0,
    next_reset_at INTEGER NOT NULL,
    order_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_subs_user ON subscriptions(user_id, status);
CREATE TABLE IF NOT EXISTS subscription_logs (
    id TEXT PRIMARY KEY,
    subscription_id TEXT NOT NULL,
    day_key TEXT NOT NULL,
    used INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sub_logs ON subscription_logs(subscription_id, day_key);
CREATE TABLE IF NOT EXISTS api_keys (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    key TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_api_keys_user ON api_keys(user_id, revoked_at);
`;

/** 北京时间当天 00:00 的时间戳（套餐积分发放点）。 */
function beijingDayStart(now = Date.now()) {
    const offset = 8 * 3600_000;
    return Math.floor((now + offset) / 86400_000) * 86400_000 - offset;
}

function beijingDayKey(now = Date.now()) {
    return new Date(now + 8 * 3600_000).toISOString().slice(0, 10);
}

export class CloudStore {    readonly db: DatabaseSync;
    constructor(directory: string) {
        fs.mkdirSync(directory, { recursive: true });
        this.db = new DatabaseSync(path.join(directory, "cloud.sqlite"));
        this.db.exec(SCHEMA);
        this.seedSettings();
        this.migrateOrders();
        this.seedPlans();
    }

    /** 老库补列：orders.kind / orders.plan_id。 */
    private migrateOrders() {
        const columns = this.db.prepare("PRAGMA table_info(orders)").all() as { name: string }[];
        const names = new Set(columns.map((column) => column.name));
        if (!names.has("kind")) this.db.exec("ALTER TABLE orders ADD COLUMN kind TEXT NOT NULL DEFAULT 'credits'");
        if (!names.has("plan_id")) this.db.exec("ALTER TABLE orders ADD COLUMN plan_id TEXT");
    }

    private seedPlans() {
        const count = (this.db.prepare("SELECT COUNT(*) AS n FROM plans").get() as { n: number }).n;
        if (count > 0) return;
        const insert = this.db.prepare("INSERT INTO plans(id, name, price_fen, days, daily_credits, max_concurrency, note, sort_order, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)");
        const now = Date.now();
        insert.run("plan-basic", "基础版", 2900, 30, 120, 2, "适合轻度创作", 1, now);
        insert.run("plan-pro", "专业版", 7900, 30, 380, 4, "适合日常批量出图", 2, now);
        insert.run("plan-flagship", "旗舰版", 19900, 30, 1100, 8, "适合高频/API 调用", 3, now);
    }

    private seedSettings() {
        const insert = this.db.prepare("INSERT OR IGNORE INTO app_settings(key, value) VALUES (?, ?)");
        insert.run("registration_open", "1");
        insert.run("signup_credits", "0");
        insert.run("packages", JSON.stringify([
            { id: "p10", label: "10 元", amountFen: 1000, credits: 100 },
            { id: "p50", label: "50 元", amountFen: 5000, credits: 520 },
            { id: "p100", label: "100 元", amountFen: 10000, credits: 1100 },
        ]));
    }

    close() { this.db.close(); }

    // ---------- 设置 ----------
    setting(key: string, fallback = "") {
        const row = this.db.prepare("SELECT value FROM app_settings WHERE key = ?").get(key) as { value?: string } | undefined;
        return row?.value ?? fallback;
    }
    setSetting(key: string, value: string) {
        this.db.prepare("INSERT INTO app_settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
    }
    packages(): { id: string; label: string; amountFen: number; credits: number }[] {
        try { return JSON.parse(this.setting("packages", "[]")) as { id: string; label: string; amountFen: number; credits: number }[]; }
        catch { return []; }
    }

    // ---------- 全站渠道（仅管理员可改，密钥只留服务端） ----------
    channels<T>(): T[] {
        try { return JSON.parse(this.setting("channels", "[]")) as T[]; }
        catch { return []; }
    }
    setChannels<T>(channels: T[]) {
        this.setSetting("channels", JSON.stringify(channels));
    }

    // ---------- 用户 ----------
    userByEmail(email: string) {
        return this.db.prepare("SELECT * FROM users WHERE email = ?").get(email.toLowerCase()) as Record<string, unknown> | undefined;
    }
    userById(id: string) {
        return this.db.prepare("SELECT * FROM users WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    }
    createUser(input: { email: string; passwordHash: string; role?: UserRole }) {
        const id = randomUUID();
        this.db.prepare("INSERT INTO users(id, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)")
            .run(id, input.email.toLowerCase(), input.passwordHash, input.role ?? "user", Date.now());
        return id;
    }
    updatePassword(userId: string, passwordHash: string) {
        this.db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(passwordHash, userId);
    }
    touchLogin(userId: string) {
        this.db.prepare("UPDATE users SET last_login_at = ? WHERE id = ?").run(Date.now(), userId);
    }
    listUsers(): CloudUser[] {
        const rows = this.db.prepare("SELECT * FROM users ORDER BY created_at DESC").all() as Record<string, unknown>[];
        return rows.map(toUser);
    }
    setUserRole(userId: string, role: UserRole) { this.db.prepare("UPDATE users SET role = ? WHERE id = ?").run(role, userId); }
    setUserStatus(userId: string, status: "active" | "banned") { this.db.prepare("UPDATE users SET status = ? WHERE id = ?").run(status, userId); }
    countUsers() { return (this.db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n; }

    // ---------- 会话 ----------
    createSession(userId: string, tokenHash: string, userAgent?: string) {
        const id = randomUUID();
        const now = Date.now();
        this.db.prepare("INSERT INTO sessions(id, user_id, token_hash, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?, ?)")
            .run(id, userId, tokenHash, now, now + 30 * 24 * 3600 * 1000, userAgent ?? null);
        return id;
    }
    sessionUser(tokenHash: string) {
        const row = this.db.prepare(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?`).get(tokenHash, Date.now()) as Record<string, unknown> | undefined;
        return row ? toUser(row) : undefined;
    }
    deleteSession(tokenHash: string) { this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash); }
    deleteUserSessions(userId: string) { this.db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId); }

    // ---------- 邮箱验证码 ----------
    saveCode(email: string, purpose: string, codeHash: string) {
        this.db.prepare("INSERT INTO email_codes(id, email, purpose, code_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)")
            .run(randomUUID(), email.toLowerCase(), purpose, codeHash, Date.now() + 10 * 60 * 1000, Date.now());
    }
    latestCode(email: string, purpose: string) {
        return this.db.prepare("SELECT * FROM email_codes WHERE email = ? AND purpose = ? AND used_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1")
            .get(email.toLowerCase(), purpose, Date.now()) as Record<string, unknown> | undefined;
    }
    bumpCodeAttempt(id: string) { this.db.prepare("UPDATE email_codes SET attempts = attempts + 1 WHERE id = ?").run(id); }
    useCode(id: string) { this.db.prepare("UPDATE email_codes SET used_at = ? WHERE id = ?").run(Date.now(), id); }
    lastCodeAt(email: string, purpose: string) {
        const row = this.db.prepare("SELECT created_at FROM email_codes WHERE email = ? AND purpose = ? ORDER BY created_at DESC LIMIT 1").get(email.toLowerCase(), purpose) as { created_at?: number } | undefined;
        return row?.created_at ?? 0;
    }

    // ---------- 积分 ----------
    balance(userId: string) {
        const earned = (this.db.prepare("SELECT COALESCE(SUM(delta), 0) AS n FROM credit_ledger WHERE user_id = ?").get(userId) as { n: number }).n;
        const held = (this.db.prepare("SELECT COALESCE(SUM(amount), 0) AS n FROM credit_holds WHERE user_id = ? AND status = 'held'").get(userId) as { n: number }).n;
        return earned - held;
    }
    ledger(userId: string, limit = 100): CreditEntry[] {
        const rows = this.db.prepare("SELECT * FROM credit_ledger WHERE user_id = ? ORDER BY created_at DESC LIMIT ?").all(userId, limit) as Record<string, unknown>[];
        return rows.map((row) => ({
            id: String(row.id), userId: String(row.user_id), delta: Number(row.delta), type: String(row.type),
            balanceAfter: Number(row.balance_after), memo: (row.memo as string) ?? null, ref: (row.ref as string) ?? null,
            operatorId: (row.operator_id as string) ?? null, createdAt: Number(row.created_at),
        }));
    }
    addCredits(input: { userId: string; delta: number; type: string; memo?: string; ref?: string; operatorId?: string }) {
        const after = this.balance(input.userId) + input.delta;
        this.db.prepare("INSERT INTO credit_ledger(id, user_id, delta, type, balance_after, memo, ref, operator_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
            .run(randomUUID(), input.userId, input.delta, input.type, after, input.memo ?? null, input.ref ?? null, input.operatorId ?? null, Date.now());
        return after;
    }
    holdCredits(input: { userId: string; amount: number; ref: string }) {
        if (this.balance(input.userId) < input.amount) return false;
        this.db.prepare("INSERT INTO credit_holds(id, user_id, amount, ref, status, created_at) VALUES (?, ?, ?, ?, 'held', ?)")
            .run(randomUUID(), input.userId, input.amount, input.ref, Date.now());
        return true;
    }
    settleHold(ref: string, actualAmount: number, memo?: string) {
        const row = this.db.prepare("SELECT * FROM credit_holds WHERE ref = ? AND status = 'held'").get(ref) as Record<string, unknown> | undefined;
        if (!row) return false;
        this.db.prepare("UPDATE credit_holds SET status = 'settled', settled_at = ? WHERE ref = ?").run(Date.now(), ref);
        if (actualAmount > 0) this.addCredits({ userId: String(row.user_id), delta: -actualAmount, type: "consume", memo: memo ?? "生成消耗", ref });
        return true;
    }
    releaseHold(ref: string) {
        const row = this.db.prepare("SELECT * FROM credit_holds WHERE ref = ? AND status = 'held'").get(ref) as Record<string, unknown> | undefined;
        if (!row) return false;
        this.db.prepare("UPDATE credit_holds SET status = 'released', settled_at = ? WHERE ref = ?").run(Date.now(), ref);
        return true;
    }

    // ---------- 订单 ----------
    createOrder(input: { userId: string; outTradeNo: string; amountFen: number; credits: number; kind?: string; planId?: string }) {
        const id = randomUUID();
        this.db.prepare("INSERT INTO orders(id, user_id, out_trade_no, amount_fen, credits, status, kind, plan_id, created_at) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)")
            .run(id, input.userId, input.outTradeNo, input.amountFen, input.credits, input.kind ?? "credits", input.planId ?? null, Date.now());
        return id;
    }
    orderByTradeNo(outTradeNo: string) {
        return this.db.prepare("SELECT * FROM orders WHERE out_trade_no = ?").get(outTradeNo) as Record<string, unknown> | undefined;
    }
    orderById(id: string) {
        return this.db.prepare("SELECT * FROM orders WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    }
    listOrders(limit = 200) {
        return this.db.prepare("SELECT o.*, u.email FROM orders o JOIN users u ON u.id = o.user_id ORDER BY o.created_at DESC LIMIT ?").all(limit) as Record<string, unknown>[];
    }
    userOrders(userId: string, limit = 100) {
        return this.db.prepare("SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT ?").all(userId, limit) as Record<string, unknown>[];
    }
    /** 最近一笔仍未支付的订单（用于阻止重复下单）。 */
    pendingOrderForUser(userId: string) {
        return this.db.prepare("SELECT * FROM orders WHERE user_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 1").get(userId) as Record<string, unknown> | undefined;
    }
    /** 超时未支付的订单自动关闭。 */
    expirePendingOrders(userId: string, olderThan: number) {
        this.db.prepare("UPDATE orders SET status = 'closed' WHERE user_id = ? AND status = 'pending' AND created_at < ?").run(userId, olderThan);
    }
    closeOrder(outTradeNo: string) {
        this.db.prepare("UPDATE orders SET status = 'closed' WHERE out_trade_no = ? AND status = 'pending'").run(outTradeNo);
        return this.orderByTradeNo(outTradeNo);
    }
    /** 累计充值（仅统计已到账订单）。 */
    rechargeStats(userId: string) {
        const row = this.db.prepare("SELECT COALESCE(SUM(amount_fen), 0) AS fen, COALESCE(SUM(credits), 0) AS credits FROM orders WHERE user_id = ? AND status = 'paid'").get(userId) as { fen: number; credits: number };
        return { amountFen: Number(row.fen), credits: Number(row.credits) };
    }
    /** 累计生成：任务条数与图片张数。 */
    generationStats(userId: string) {
        const row = this.db.prepare("SELECT COUNT(*) AS tasks, COALESCE(SUM(count), 0) AS images FROM generations WHERE user_id = ?").get(userId) as { tasks: number; images: number };
        return { tasks: Number(row.tasks), images: Number(row.images) };
    }
    markOrderPaid(outTradeNo: string, raw?: string) {
        const order = this.orderByTradeNo(outTradeNo);
        if (!order || order.status !== "pending") return order;
        this.db.prepare("UPDATE orders SET status = 'paid', paid_at = ?, raw = ? WHERE out_trade_no = ?").run(Date.now(), raw ?? null, outTradeNo);
        if (String(order.kind ?? "credits") === "plan" && order.plan_id) {
            const planId = String(order.plan_id);
            const userId = String(order.user_id);
            const current = this.activeSubscription(userId);
            if (current && String(current.plan_id) !== planId) {
                // 不同套餐：升级保留原到期时间，只补差价。
                this.upgradePlan(userId, planId, String(order.id));
                this.audit(userId, "plan-upgraded", outTradeNo, planId);
            } else {
                this.activatePlan(userId, planId, String(order.id));
                this.audit(userId, "plan-activated", outTradeNo, planId);
            }
        } else {
            this.addCredits({ userId: String(order.user_id), delta: Number(order.credits), type: "recharge", memo: "充值到账", ref: outTradeNo });
        }
        return this.orderByTradeNo(outTradeNo);
    }

    // ---------- 套餐 ----------
    plans() {
        return this.db.prepare("SELECT * FROM plans WHERE active = 1 ORDER BY sort_order ASC, created_at ASC").all() as Record<string, unknown>[];
    }
    planById(id: string) {
        return this.db.prepare("SELECT * FROM plans WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    }
    /** 当前有效订阅（过期自动落库为 expired）。 */
    activeSubscription(userId: string) {
        const row = this.db.prepare("SELECT * FROM subscriptions WHERE user_id = ? AND status = 'active' ORDER BY created_at DESC LIMIT 1").get(userId) as Record<string, unknown> | undefined;
        if (!row) return undefined;
        if (Number(row.expires_at) <= Date.now()) {
            this.db.prepare("UPDATE subscriptions SET status = 'expired', updated_at = ? WHERE id = ?").run(Date.now(), String(row.id));
            return undefined;
        }
        return row;
    }
    /** 订阅概览：每日发放额度、已累计领取、下次发放时间。 */
    subscriptionOverview(userId: string) {
        this.grantDuePlanCredits(userId);
        const row = this.activeSubscription(userId);
        if (!row) return null;
        const granted = this.db.prepare("SELECT COALESCE(SUM(used), 0) AS n FROM subscription_logs WHERE subscription_id = ?").get(String(row.id)) as { n: number };
        return {
            id: String(row.id), planId: String(row.plan_id), planName: String(row.plan_name), status: String(row.status),
            dailyCredits: Number(row.daily_credits), maxConcurrency: Number(row.max_concurrency),
            startedAt: Number(row.started_at), expiresAt: Number(row.expires_at),
            grantedTotal: Number(granted.n), nextGrantAt: Number(row.next_reset_at),
        };
    }
    /**
     * 套餐积分按天发放：购买当天立即发一天，之后每天北京时间 00:00 把额度加进余额。
     * 余额永久有效，套餐到期只是不再发放，已到账的积分不会消失。
     * 用 subscription_logs 的 (订阅, 日期) 唯一键去重，跨天补发也不会重复。
     */
    grantDuePlanCredits(userId: string) {
        const row = this.activeSubscription(userId);
        if (!row) return 0;
        const daily = Math.max(0, Number(row.daily_credits));
        if (daily <= 0) return 0;
        const now = Date.now();
        const expiresAt = Number(row.expires_at);
        const exists = this.db.prepare("SELECT 1 AS ok FROM subscription_logs WHERE subscription_id = ? AND day_key = ?");
        // 历史订阅可能停在“下个 00:00”且第一天没发过，从开通当天补起。
        const startDay = beijingDayStart(Number(row.started_at));
        let cursor = Number(row.next_reset_at);
        if (cursor > startDay && !exists.get(String(row.id), beijingDayKey(Number(row.started_at)))) cursor = startDay;
        let granted = 0;
        let guard = 0;
        const insert = this.db.prepare("INSERT INTO subscription_logs(id, subscription_id, day_key, used, updated_at) VALUES (?, ?, ?, ?, ?)");
        while (cursor <= now && cursor < expiresAt && guard < 62) {
            const key = beijingDayKey(cursor);
            if (!exists.get(String(row.id), key)) {
                insert.run(randomUUID(), String(row.id), key, daily, now);
                this.addCredits({ userId, delta: daily, type: "plan_daily", memo: `套餐每日发放：${String(row.plan_name)}`, ref: `plan:${String(row.id)}:${key}` });
                granted += daily;
            }
            cursor += 86400000;
            guard++;
        }
        if (cursor !== Number(row.next_reset_at)) this.db.prepare("UPDATE subscriptions SET next_reset_at = ?, updated_at = ? WHERE id = ?").run(cursor, now, String(row.id));
        return granted;
    }
    /** 换套餐报价：新开 / 续费 / 升级补差价 / 不可降级。 */
    planQuote(userId: string, planId: string) {
        const plan = this.planById(planId);
        if (!plan) return null;
        const now = Date.now();
        const current = this.activeSubscription(userId);
        const priceFen = Number(plan.price_fen);
        if (!current) return { mode: "new", amountFen: priceFen, remainingDays: 0, currentValueFen: 0, targetValueFen: priceFen };
        const remainingDays = Math.max(1, Math.ceil((Number(current.expires_at) - now) / 86400000));
        if (String(current.plan_id) === planId) return { mode: "renew", amountFen: priceFen, remainingDays, currentValueFen: 0, targetValueFen: priceFen };
        const currentPlan = this.planById(String(current.plan_id));
        const currentValueFen = currentPlan ? Math.round((Number(currentPlan.price_fen) * remainingDays) / Math.max(1, Number(currentPlan.days))) : 0;
        const targetValueFen = Math.round((priceFen * remainingDays) / Math.max(1, Number(plan.days)));
        const diff = targetValueFen - currentValueFen;
        if (diff <= 0) return { mode: "downgrade", amountFen: 0, remainingDays, currentValueFen, targetValueFen };
        return { mode: "upgrade", amountFen: diff, remainingDays, currentValueFen, targetValueFen };
    }
    /** 升级：保留原到期时间，只把套餐等级和每日额度换掉。 */
    upgradePlan(userId: string, planId: string, orderId?: string) {
        const plan = this.planById(planId);
        const current = this.activeSubscription(userId);
        if (!plan || !current) return null;
        const daily = Math.max(0, Number(plan.daily_credits) || 0);
        const concurrency = Math.max(1, Number(plan.max_concurrency) || 1);
        this.db.prepare("UPDATE subscriptions SET plan_id = ?, plan_name = ?, daily_credits = ?, max_concurrency = ?, order_id = ?, updated_at = ? WHERE id = ?")
            .run(planId, String(plan.name), daily, concurrency, orderId ?? null, Date.now(), String(current.id));
        return String(current.id);
    }
    /** 支付成功后开通/顺延套餐：同套餐顺延，换套餐则旧订阅作废、新订阅从今天开始。 */
    activatePlan(userId: string, planId: string, orderId?: string) {
        const plan = this.planById(planId);
        if (!plan) return null;
        const now = Date.now();
        const days = Math.max(1, Number(plan.days) || 30);
        const daily = Math.max(0, Number(plan.daily_credits) || 0);
        const concurrency = Math.max(1, Number(plan.max_concurrency) || 1);
        const current = this.activeSubscription(userId);
        const planName = String(plan.name);
        if (current && String(current.plan_id) === planId) {
            const expiresAt = Math.max(Number(current.expires_at), now) + days * 86400000;
            this.db.prepare("UPDATE subscriptions SET expires_at = ?, daily_credits = ?, max_concurrency = ?, order_id = ?, updated_at = ? WHERE id = ?")
                .run(expiresAt, daily, concurrency, orderId ?? null, now, String(current.id));
            this.grantDuePlanCredits(userId);
            return String(current.id);
        }
        if (current) this.db.prepare("UPDATE subscriptions SET status = 'expired', updated_at = ? WHERE id = ?").run(now, String(current.id));
        const id = randomUUID();
        // next_reset_at 从开通当天 00:00 起算，首次调用会立刻发放第一天的积分。
        this.db.prepare("INSERT INTO subscriptions(id, user_id, plan_id, plan_name, status, daily_credits, max_concurrency, started_at, expires_at, used_today, next_reset_at, order_id, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?, 0, ?, ?, ?, ?)")
            .run(id, userId, planId, planName, daily, concurrency, now, now + days * 86400000, beijingDayStart(now), orderId ?? null, now, now);
        this.grantDuePlanCredits(userId);
        return id;
    }

    // ---------- 对外 API Key ----------
    private createApiKey(userId: string) {
        const key = `ic_live_${randomBytes(24).toString("hex")}`;
        this.db.prepare("INSERT INTO api_keys(id, user_id, key, created_at) VALUES (?, ?, ?, ?)").run(randomUUID(), userId, key, Date.now());
        return key;
    }
    apiKeyForUser(userId: string) {
        const row = this.db.prepare("SELECT key FROM api_keys WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1").get(userId) as { key?: string } | undefined;
        return row?.key ?? null;
    }
    /** 没有 Key 时自动创建，保证每个用户都有一把。 */
    ensureApiKey(userId: string) {
        return this.apiKeyForUser(userId) ?? this.createApiKey(userId);
    }
    /** 重新生成：旧 Key 立即失效。 */
    regenerateApiKey(userId: string) {
        this.db.prepare("UPDATE api_keys SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").run(Date.now(), userId);
        return this.createApiKey(userId);
    }
    revokeApiKey(userId: string) {
        const info = this.db.prepare("UPDATE api_keys SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").run(Date.now(), userId);
        return Number(info.changes) > 0;
    }
    userByApiKey(key: string) {
        if (!key) return undefined;
        const row = this.db.prepare("SELECT u.* FROM api_keys k JOIN users u ON u.id = k.user_id WHERE k.key = ? AND k.revoked_at IS NULL LIMIT 1").get(key) as Record<string, unknown> | undefined;
        return row ? toUser(row) : undefined;
    }

    // ---------- 生成历史 ----------
    addGeneration(input: { userId: string; model: string; prompt?: string; count: number; cost: number; images: unknown }) {
        const id = randomUUID();
        this.db.prepare("INSERT INTO generations(id, user_id, model, prompt, count, cost, images, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
            .run(id, input.userId, input.model, input.prompt ?? null, input.count, input.cost, JSON.stringify(input.images), Date.now());
        return id;
    }
    listGenerations(userId: string, limit = 100) {
        return (this.db.prepare("SELECT g.*, u.email FROM generations g JOIN users u ON u.id = g.user_id WHERE g.user_id = ? ORDER BY g.created_at DESC LIMIT ?").all(userId, limit) as Record<string, unknown>[]).map(toGeneration);
    }
    listAllGenerations(limit = 200) {
        return (this.db.prepare("SELECT g.*, u.email FROM generations g JOIN users u ON u.id = g.user_id ORDER BY g.created_at DESC LIMIT ?").all(limit) as Record<string, unknown>[]).map(toGeneration);
    }
    generationById(id: string) {
        const row = this.db.prepare("SELECT * FROM generations WHERE id = ?").get(id) as Record<string, unknown> | undefined;
        return row ? toGeneration(row) : undefined;
    }

    audit(actorId: string | null, action: string, target?: string, detail?: string) {
        this.db.prepare("INSERT INTO audit_logs(id, actor_id, action, target, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)")
            .run(randomUUID(), actorId, action, target ?? null, detail ?? null, Date.now());
    }
}

function toGeneration(row: Record<string, unknown>) {
    let images: unknown = [];
    try { images = JSON.parse(String(row.images ?? "[]")); } catch { images = []; }
    return {
        id: String(row.id), userId: String(row.user_id), email: row.email ? String(row.email) : undefined,
        model: String(row.model), prompt: (row.prompt as string) ?? "", count: Number(row.count),
        cost: Number(row.cost), images, createdAt: Number(row.created_at),
    };
}

function toUser(row: Record<string, unknown>): CloudUser {
    return {
        id: String(row.id),
        email: String(row.email),
        role: (row.role === "admin" ? "admin" : "user") as UserRole,
        status: (row.status === "banned" ? "banned" : "active") as "active" | "banned",
        createdAt: Number(row.created_at),
        lastLoginAt: row.last_login_at ? Number(row.last_login_at) : null,
    };
}
