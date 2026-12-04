import { createHash, randomBytes, randomInt, scryptSync, timingSafeEqual } from "node:crypto";
import express, { type NextFunction, type Request, type Response } from "express";
import { logger } from "../utils/logger.js";
import { sendCodeMail, mailSettings, type MailPurpose } from "./mailer.js";
import type { CloudStore, CloudUser } from "./store.js";

const COOKIE = "canvas_session";
const SESSION_MS = 30 * 24 * 3600 * 1000;
const QQ_MAIL = /^[a-z0-9._%+-]+@(?:qq|foxmail)\.com$/i;

export type AuthedUser = CloudUser;

export function hashPassword(password: string) {
    const salt = randomBytes(16).toString("hex");
    const hash = scryptSync(password, salt, 64).toString("hex");
    return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password: string, stored: string) {
    const [scheme, salt, hash] = stored.split("$");
    if (scheme !== "scrypt" || !salt || !hash) return false;
    const expected = Buffer.from(hash, "hex");
    const actual = scryptSync(password, salt, expected.length);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function sha256(value: string) {
    return createHash("sha256").update(value).digest("hex");
}

function secret(store: CloudStore) {
    const existing = store.setting("session_secret");
    if (existing) return existing;
    const created = randomBytes(32).toString("hex");
    store.setSetting("session_secret", created);
    return created;
}

function codeKey(store: CloudStore, email: string, purpose: string, code: string) {
    return sha256(`${secret(store)}:${email.toLowerCase()}:${purpose}:${code}`);
}

function readCookie(req: Request, name: string) {
    const header = req.headers.cookie;
    if (!header) return "";
    for (const part of header.split(";")) {
        const index = part.indexOf("=");
        if (index < 0) continue;
        if (part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim());
    }
    return "";
}

function setSessionCookie(res: Response, token: string, req?: Request) {
    const attrs = [`${COOKIE}=${encodeURIComponent(token)}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${SESSION_MS / 1000}`];
    if (process.env.CANVAS_COOKIE_SECURE === "1" || req?.secure) attrs.push("Secure");
    res.setHeader("Set-Cookie", attrs.join("; "));
}

function clearSessionCookie(res: Response) {
    res.setHeader("Set-Cookie", `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

export function issueSession(store: CloudStore, userId: string, userAgent?: string) {
    const token = randomBytes(32).toString("base64url");
    store.createSession(userId, sha256(token), userAgent);
    return token;
}

export function userFromRequest(store: CloudStore, req: Request) {
    const token = readCookie(req, COOKIE);
    if (!token) return undefined;
    const user = store.sessionUser(sha256(token));
    if (user?.status === "banned") return undefined;
    return user;
}

/** WebSocket 升级只有原始请求头，单独解析一次 Cookie。 */
export function userIdFromCookieHeader(store: CloudStore, header?: string) {
    if (!header) return undefined;
    for (const part of header.split(";")) {
        const index = part.indexOf("=");
        if (index < 0) continue;
        if (part.slice(0, index).trim() !== COOKIE) continue;
        const token = decodeURIComponent(part.slice(index + 1).trim());
        if (!token) return undefined;
        const user = store.sessionUser(sha256(token));
        return user?.status === "banned" ? undefined : user?.id;
    }
    return undefined;
}

export function requireAuth(store: CloudStore) {
    return (req: Request, res: Response, next: NextFunction) => {
        const user = userFromRequest(store, req);
        if (!user) return void res.status(401).json({ ok: false, error: "请先登录" });
        res.locals.user = user;
        next();
    };
}

export function requireAdmin(store: CloudStore) {
    return (req: Request, res: Response, next: NextFunction) => {
        const user = userFromRequest(store, req);
        if (!user) return void res.status(401).json({ ok: false, error: "请先登录" });
        if (user.role !== "admin") return void res.status(403).json({ ok: false, error: "需要管理员权限" });
        res.locals.user = user;
        next();
    };
}

// 简单的内存限流：验证码与登录失败次数。
function limiter(max: number, windowMs: number) {
    const hits = new Map<string, number[]>();
    return (key: string) => {
        const now = Date.now();
        const list = (hits.get(key) ?? []).filter((at) => now - at < windowMs);
        if (list.length >= max) return false;
        list.push(now);
        hits.set(key, list);
        return true;
    };
}

function profile(user: CloudUser) {
    return { id: user.id, email: user.email, role: user.role, status: user.status, createdAt: user.createdAt };
}

export function createAuthRouter(store: CloudStore) {
    const router = express.Router();
    const sendLimit = limiter(5, 10 * 60 * 1000);
    const loginLimit = limiter(10, 10 * 60 * 1000);
    // 账号级锁定：同一邮箱连续失败 5 次锁 15 分钟（防撞库，与 IP 限流互补）。
    const LOGIN_LOCK_AFTER = 5;
    const LOGIN_LOCK_MS = 15 * 60 * 1000;
    const loginFailures = new Map<string, { count: number; last: number; lockedUntil: number }>();
    const accountLocked = (email: string) => {
        const row = loginFailures.get(email);
        if (!row) return false;
        if (row.lockedUntil > Date.now()) return true;
        if (Date.now() - row.last > LOGIN_LOCK_MS) loginFailures.delete(email);
        return false;
    };
    const recordLoginFailure = (email: string) => {
        const row = loginFailures.get(email) ?? { count: 0, last: 0, lockedUntil: 0 };
        row.count += 1;
        row.last = Date.now();
        if (row.count >= LOGIN_LOCK_AFTER) row.lockedUntil = Date.now() + LOGIN_LOCK_MS;
        loginFailures.set(email, row);
        if (loginFailures.size > 5000) {
            const now = Date.now();
            for (const [key, value] of loginFailures) if (value.lockedUntil < now && now - value.last > LOGIN_LOCK_MS) loginFailures.delete(key);
        }
    };
    const dev = process.env.NODE_ENV !== "production";

    router.get("/me", (req, res) => {
        const user = userFromRequest(store, req);
        if (!user) return void res.json({ ok: true, user: null });
        // 顺带补发套餐每日积分（顶栏会定时轮询这里）。
        store.grantDuePlanCredits(user.id);
        const subscription = store.activeSubscription(user.id);
        res.json({
            ok: true,
            user: profile(user),
            balance: store.balance(user.id),
            plan: subscription ? { planId: String(subscription.plan_id), planName: String(subscription.plan_name) } : null,
        });
    });

    router.post("/send-code", async (req, res) => {
        const email = String(req.body?.email ?? "").trim().toLowerCase();
        const purpose = String(req.body?.purpose ?? "register") as MailPurpose;
        if (!QQ_MAIL.test(email)) return void res.status(400).json({ ok: false, error: "仅支持 QQ 邮箱（@qq.com / @foxmail.com）" });
        if (purpose !== "register" && purpose !== "reset") return void res.status(400).json({ ok: false, error: "参数不正确" });
        if (purpose === "register") {
            if (store.setting("registration_open", "1") !== "1") return void res.status(403).json({ ok: false, error: "当前未开放注册" });
            if (store.userByEmail(email)) return void res.status(409).json({ ok: false, error: "该邮箱已注册" });
        } else if (!store.userByEmail(email)) {
            return void res.status(404).json({ ok: false, error: "该邮箱尚未注册" });
        }
        const key = `${purpose}:${email}`;
        if (!sendLimit(key)) return void res.status(429).json({ ok: false, error: "发送太频繁，请稍后再试" });
        if (Date.now() - store.lastCodeAt(email, purpose) < 60 * 1000) return void res.status(429).json({ ok: false, error: "60 秒内只能发送一次" });
        const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
        store.saveCode(email, purpose, codeKey(store, email, purpose, code));
        try {
            const result = await sendCodeMail(email, code, purpose, mailSettings(store));
            logger.info(`[cloud] verification code sent to ${email} (${purpose})`);
            res.json({ ok: true, delivered: result.delivered, ...(dev && !result.delivered ? { devCode: code } : {}) });
        } catch (error) {
            logger.error("[cloud] send mail failed", { email, error });
            res.status(502).json({ ok: false, error: "验证码发送失败，请稍后重试" });
        }
    });

    router.post("/register", (req, res) => {
        const email = String(req.body?.email ?? "").trim().toLowerCase();
        const code = String(req.body?.code ?? "").trim();
        const password = String(req.body?.password ?? "");
        const confirm = String(req.body?.passwordConfirm ?? "");
        if (store.setting("registration_open", "1") !== "1") return void res.status(403).json({ ok: false, error: "当前未开放注册" });
        if (!QQ_MAIL.test(email)) return void res.status(400).json({ ok: false, error: "仅支持 QQ 邮箱（@qq.com / @foxmail.com）" });
        if (store.userByEmail(email)) return void res.status(409).json({ ok: false, error: "该邮箱已注册" });
        if (password.length < 8) return void res.status(400).json({ ok: false, error: "密码至少 8 位" });
        if (password !== confirm) return void res.status(400).json({ ok: false, error: "两次输入的密码不一致" });
        const row = store.latestCode(email, "register");
        if (!row) return void res.status(400).json({ ok: false, error: "验证码已过期，请重新获取" });
        if (Number(row.attempts) >= 5) return void res.status(429).json({ ok: false, error: "验证码错误次数过多，请重新获取" });
        if (row.code_hash !== codeKey(store, email, "register", code)) {
            store.bumpCodeAttempt(String(row.id));
            return void res.status(400).json({ ok: false, error: "验证码不正确" });
        }
        store.useCode(String(row.id));
        const userId = store.createUser({ email, passwordHash: hashPassword(password) });
        const grant = Number(store.setting("signup_credits", "0")) || 0;
        if (grant > 0) store.addCredits({ userId, delta: grant, type: "signup", memo: "注册赠送" });
        const token = issueSession(store, userId, req.get("user-agent") ?? undefined);
        setSessionCookie(res, token, req);
        store.touchLogin(userId);
        store.audit(userId, "register", email);
        const user = store.userById(userId)!;
        res.json({ ok: true, user: profile(user as CloudUser), balance: store.balance(userId) });
    });

    router.post("/login", (req, res) => {
        const email = String(req.body?.email ?? "").trim().toLowerCase();
        const password = String(req.body?.password ?? "");
        if (!QQ_MAIL.test(email)) return void res.status(400).json({ ok: false, error: "仅支持 QQ 邮箱登录" });
        if (accountLocked(email)) return void res.status(429).json({ ok: false, error: "尝试次数过多，账号已临时锁定，请 15 分钟后再试" });
        const key = `login:${req.ip}:${email}`;
        if (!loginLimit(key)) return void res.status(429).json({ ok: false, error: "尝试次数过多，请稍后再试" });
        const row = store.userByEmail(email);
        if (!row || !verifyPassword(password, String(row.password_hash))) {
            recordLoginFailure(email);
            return void res.status(401).json({ ok: false, error: "邮箱或密码不正确" });
        }
        if (row.status === "banned") return void res.status(403).json({ ok: false, error: "账号已被禁用" });
        loginFailures.delete(email);
        const userId = String(row.id);
        store.touchLogin(userId);
        const token = issueSession(store, userId, req.get("user-agent") ?? undefined);
        setSessionCookie(res, token, req);
        res.json({ ok: true, user: profile(toUser(row)), balance: store.balance(userId) });
    });

    router.post("/logout", (req, res) => {
        const token = readCookie(req, COOKIE);
        if (token) store.deleteSession(sha256(token));
        clearSessionCookie(res);
        res.json({ ok: true });
    });

    router.post("/reset-password", (req, res) => {
        const email = String(req.body?.email ?? "").trim().toLowerCase();
        const code = String(req.body?.code ?? "").trim();
        const password = String(req.body?.password ?? "");
        const confirm = String(req.body?.passwordConfirm ?? "");
        if (!QQ_MAIL.test(email)) return void res.status(400).json({ ok: false, error: "仅支持 QQ 邮箱（@qq.com / @foxmail.com）" });
        if (password.length < 8) return void res.status(400).json({ ok: false, error: "密码至少 8 位" });
        if (password !== confirm) return void res.status(400).json({ ok: false, error: "两次输入的密码不一致" });
        const user = store.userByEmail(email);
        if (!user) return void res.status(404).json({ ok: false, error: "该邮箱尚未注册" });
        const row = store.latestCode(email, "reset");
        if (!row) return void res.status(400).json({ ok: false, error: "验证码已过期，请重新获取" });
        if (Number(row.attempts) >= 5) return void res.status(429).json({ ok: false, error: "验证码错误次数过多，请重新获取" });
        if (row.code_hash !== codeKey(store, email, "reset", code)) {
            store.bumpCodeAttempt(String(row.id));
            return void res.status(400).json({ ok: false, error: "验证码不正确" });
        }
        store.useCode(String(row.id));
        const userId = String(user.id);
        store.updatePassword(userId, hashPassword(password));
        store.deleteUserSessions(userId);
        store.audit(userId, "reset-password", email);
        res.json({ ok: true });
    });

    router.post("/change-password", (req, res) => {
        const user = userFromRequest(store, req);
        if (!user) return void res.status(401).json({ ok: false, error: "请先登录" });
        const current = String(req.body?.currentPassword ?? "");
        const password = String(req.body?.password ?? "");
        const confirm = String(req.body?.passwordConfirm ?? "");
        const row = store.userByEmail(user.email);
        if (!row || !verifyPassword(current, String(row.password_hash))) return void res.status(400).json({ ok: false, error: "当前密码不正确" });
        if (password.length < 8) return void res.status(400).json({ ok: false, error: "新密码至少 8 位" });
        if (password !== confirm) return void res.status(400).json({ ok: false, error: "两次输入的新密码不一致" });
        store.updatePassword(user.id, hashPassword(password));
        store.deleteUserSessions(user.id);
        const token = issueSession(store, user.id, req.get("user-agent") ?? undefined);
        setSessionCookie(res, token);
        store.audit(user.id, "change-password", user.email);
        res.json({ ok: true });
    });

    return router;
}

function toUser(row: Record<string, unknown>): CloudUser {
    return {
        id: String(row.id), email: String(row.email),
        role: row.role === "admin" ? "admin" : "user",
        status: row.status === "banned" ? "banned" : "active",
        createdAt: Number(row.created_at), lastLoginAt: row.last_login_at ? Number(row.last_login_at) : null,
    };
}
