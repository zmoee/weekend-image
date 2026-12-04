import { useCallback, useEffect, useState } from "react";
import { RefreshCw, Search } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Switch } from "@infinite-canvas/plugin-sdk/ui/switch";

type AdminUser = { id: string; email: string; role: "admin" | "user"; status: "active" | "banned"; balance: number; createdAt: number; lastLoginAt: number | null };
type AdminOrder = { id: string; outTradeNo: string; email: string; amountFen: number; credits: number; status: string; paidAt: number | null; createdAt: number };

async function api<T>(url: string, init?: RequestInit): Promise<T> {
    const response = await fetch(url, {
        headers: init?.body ? { "content-type": "application/json" } : undefined,
        ...init,
    });
    const data = await response.json().catch(() => ({ ok: false, error: "网络异常" })) as { ok?: boolean; error?: string } & T;
    if (!response.ok || data.ok === false) throw new Error(data.error || "请求失败");
    return data;
}

function formatTime(value: number | null) {
    if (!value) return "—";
    return new Date(value).toLocaleString("zh-CN", { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function ErrorNote({ message }: { message: string }) {
    if (!message) return null;
    return <p className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">{message}</p>;
}

/* ---------------- 用户管理 ---------------- */

export function ConfigAdminUsers() {
    const [users, setUsers] = useState<AdminUser[]>([]);
    const [keyword, setKeyword] = useState("");
    const [error, setError] = useState("");
    const [loading, setLoading] = useState(true);

    const load = useCallback(async () => {
        try {
            const data = await api<{ users: AdminUser[] }>("/api/admin/users");
            setUsers(data.users);
            setError("");
        } catch (cause) { setError(cause instanceof Error ? cause.message : "加载失败"); }
        finally { setLoading(false); }
    }, []);
    useEffect(() => { void load(); }, [load]);

    const adjust = async (user: AdminUser) => {
        const raw = window.prompt(`为 ${user.email} 调整积分（可输入负数）：`, "10");
        if (raw === null) return;
        const delta = Math.trunc(Number(raw));
        if (!delta) return;
        const memo = window.prompt("调整原因（必填）：", "管理员调整");
        if (!memo) return;
        try {
            await api(`/api/admin/users/${user.id}/credits`, { method: "POST", body: JSON.stringify({ delta, memo }) });
            await load();
        } catch (cause) { setError(cause instanceof Error ? cause.message : "调整失败"); }
    };

    const patch = async (user: AdminUser, body: Record<string, string>) => {
        try {
            await api(`/api/admin/users/${user.id}`, { method: "PATCH", body: JSON.stringify(body) });
            await load();
        } catch (cause) { setError(cause instanceof Error ? cause.message : "操作失败"); }
    };

    const filtered = users.filter((user) => user.email.includes(keyword.trim().toLowerCase()));

    return <div className="w-full space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-muted-foreground">共 {users.length} 个账号</p>
            <label className="flex h-9 w-full max-w-[240px] items-center gap-2 rounded-lg border border-border px-3">
                <Search className="size-3.5 shrink-0 text-muted-foreground" />
                <input value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="搜索邮箱" className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground" />
            </label>
        </div>
        <ErrorNote message={error} />

        <div className="overflow-hidden rounded-lg border border-border">
            {loading ? <p className="px-4 py-10 text-center text-sm text-muted-foreground">加载中…</p> : null}
            {!loading && !filtered.length ? <p className="px-4 py-10 text-center text-sm text-muted-foreground">没有匹配的账号</p> : null}
            {filtered.map((user, index) => <div key={user.id} className={`flex flex-wrap items-center gap-3 px-4 py-3 ${index ? "border-t border-border/60" : ""}`}>
                <span className="grid size-9 shrink-0 place-items-center rounded-full bg-gradient-to-br from-stone-500 to-stone-700 text-sm font-medium text-white">{user.email.slice(0, 1).toUpperCase()}</span>
                <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{user.email}</p>
                    <p className="mt-0.5 text-[11px] text-muted-foreground">注册 {formatTime(user.createdAt)} · 最近登录 {formatTime(user.lastLoginAt)}</p>
                </div>
                <span className="shrink-0 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-xs font-medium text-amber-600 dark:border-amber-400/30 dark:text-amber-400">{user.balance} 积分</span>
                <select value={user.role} onChange={(event) => void patch(user, { role: event.target.value })}
                    className="h-8 shrink-0 rounded-md border border-border bg-background px-2 text-xs outline-none">
                    <option value="user">普通用户</option>
                    <option value="admin">管理员</option>
                </select>
                <div className="flex shrink-0 items-center gap-1">
                    <Button type="button" variant="ghost" size="xs" onClick={() => void adjust(user)}>调整积分</Button>
                    <Button type="button" variant="ghost" size="xs" className={user.status === "active" ? "text-destructive" : ""} onClick={() => void patch(user, { status: user.status === "active" ? "banned" : "active" })}>
                        {user.status === "active" ? "封禁" : "解封"}
                    </Button>
                </div>
            </div>)}
        </div>
    </div>;
}

/* ---------------- 订单管理 ---------------- */

const statusMeta: Record<string, { label: string; className: string }> = {
    paid: { label: "已到账", className: "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" },
    pending: { label: "待支付", className: "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400" },
    closed: { label: "已关闭", className: "border-border bg-foreground/[0.04] text-muted-foreground" },
    refunded: { label: "已退款", className: "border-border bg-foreground/[0.04] text-muted-foreground" },
};

export function ConfigAdminOrders() {
    const [orders, setOrders] = useState<AdminOrder[]>([]);
    const [error, setError] = useState("");
    const load = useCallback(async () => {
        try {
            const data = await api<{ orders: AdminOrder[] }>("/api/admin/orders");
            setOrders(data.orders);
            setError("");
        } catch (cause) { setError(cause instanceof Error ? cause.message : "加载失败"); }
    }, []);
    useEffect(() => { void load(); }, [load]);

    const complete = async (order: AdminOrder) => {
        if (!window.confirm(`确认已收到 ¥${(order.amountFen / 100).toFixed(2)}，给 ${order.email} 补单？`)) return;
        try {
            await api(`/api/admin/orders/${order.id}/complete`, { method: "POST" });
            await load();
        } catch (cause) { setError(cause instanceof Error ? cause.message : "操作失败"); }
    };

    const paidTotal = orders.filter((order) => order.status === "paid").reduce((sum, order) => sum + order.amountFen, 0);
    const pendingCount = orders.filter((order) => order.status === "pending").length;

    return <div className="w-full space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-muted-foreground">共 {orders.length} 笔 · 已到账 ¥{(paidTotal / 100).toFixed(2)} · 待支付 {pendingCount} 笔</p>
            <Button type="button" variant="ghost" size="xs" className="gap-1" onClick={() => void load()}><RefreshCw className="size-3" />刷新</Button>
        </div>
        <ErrorNote message={error} />

        <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full border-collapse text-sm">
                <thead className="bg-foreground/[0.03] text-[11px] text-muted-foreground">
                    <tr>
                        <th className="px-3 py-2 text-left font-medium">订单号</th>
                        <th className="px-3 py-2 text-left font-medium">用户</th>
                        <th className="px-3 py-2 text-right font-medium">金额</th>
                        <th className="px-3 py-2 text-right font-medium">到账积分</th>
                        <th className="px-3 py-2 text-left font-medium">状态</th>
                        <th className="px-3 py-2 text-left font-medium">时间</th>
                        <th className="px-3 py-2 text-right font-medium">操作</th>
                    </tr>
                </thead>
                <tbody>
                    {orders.length ? orders.map((order) => <tr key={order.id} className="border-t border-border/60">
                        <td className="max-w-[170px] truncate px-3 py-2 font-mono text-[11px] text-muted-foreground" title={order.outTradeNo}>{order.outTradeNo}</td>
                        <td className="max-w-[150px] truncate px-3 py-2">{order.email}</td>
                        <td className="px-3 py-2 text-right tabular-nums">¥{(order.amountFen / 100).toFixed(2)}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-amber-600 dark:text-amber-400">{order.credits}</td>
                        <td className="px-3 py-2"><span className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] ${(statusMeta[order.status] ?? statusMeta.closed).className}`}>{(statusMeta[order.status] ?? statusMeta.closed).label}</span></td>
                        <td className="whitespace-nowrap px-3 py-2 text-[11px] text-muted-foreground">{formatTime(order.paidAt ?? order.createdAt)}</td>
                        <td className="px-3 py-2 text-right">{order.status === "pending" ? <Button type="button" variant="ghost" size="xs" onClick={() => void complete(order)}>人工补单</Button> : null}</td>
                    </tr>) : <tr><td colSpan={7} className="px-3 py-10 text-center text-sm text-muted-foreground">暂无订单</td></tr>}
                </tbody>
            </table>
        </div>
    </div>;
}

/* ---------------- 注册与套餐 ---------------- */

function SectionCard({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
    return <section className="rounded-lg border border-border p-4 sm:p-5">
        <h3 className="text-sm font-semibold">{title}</h3>
        {description ? <p className="mt-1 text-xs leading-5 text-muted-foreground">{description}</p> : null}
        <div className="mt-4 space-y-4">{children}</div>
    </section>;
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
    return <label className="block min-w-0 space-y-1.5">
        <span className="block text-xs font-medium text-muted-foreground">{label}</span>
        {children}
        {hint ? <span className="block text-[11px] text-muted-foreground">{hint}</span> : null}
    </label>;
}

/* ---------------- 邮件设置（QQ 邮箱 SMTP） ---------------- */

type MailSettings = { host: string; port: number; user: string; from: string; hasPass: boolean; registrationOpen: boolean; signupCredits: number };

export function ConfigAdminMail() {
    const [mail, setMail] = useState<MailSettings | null>(null);
    const [pass, setPass] = useState("");
    const [testTo, setTestTo] = useState("");
    const [notice, setNotice] = useState("");
    const [busy, setBusy] = useState(false);

    const load = useCallback(async () => {
        try {
            const data = await api<{ settings: { mail: MailSettings; registrationOpen: boolean; signupCredits: number } }>("/api/admin/settings");
            setMail({ ...data.settings.mail, registrationOpen: data.settings.registrationOpen, signupCredits: data.settings.signupCredits });
        } catch (cause) { setNotice(cause instanceof Error ? cause.message : "加载失败"); }
    }, []);
    useEffect(() => { void load(); }, [load]);

    const save = async () => {
        if (!mail) return;
        setBusy(true);
        try {
            await api("/api/admin/settings", { method: "PATCH", body: JSON.stringify({ registrationOpen: mail.registrationOpen, signupCredits: mail.signupCredits, mail: { host: mail.host, port: mail.port, user: mail.user, from: mail.from, pass: pass || undefined } }) });
            setPass("");
            setNotice("已保存");
            await load();
        } catch (cause) { setNotice(cause instanceof Error ? cause.message : "保存失败"); }
        finally { setBusy(false); }
    };

    const sendTest = async () => {
        if (!testTo.trim()) { setNotice("请填写收件邮箱"); return; }
        setBusy(true);
        try {
            await api("/api/admin/mail-test", { method: "POST", body: JSON.stringify({ to: testTo.trim() }) });
            setNotice("测试邮件已发送");
        } catch (cause) { setNotice(cause instanceof Error ? cause.message : "发送失败"); }
        finally { setBusy(false); }
    };

    if (!mail) return <p className="text-sm text-muted-foreground">加载中…</p>;

    const update = (patch: Partial<MailSettings>) => setMail({ ...mail, ...patch });

    return <div className="w-full space-y-5">
        <SectionCard title="注册">
            <div className="flex items-center gap-3">
                <Switch id="admin-registration-open" checked={mail.registrationOpen} onCheckedChange={(checked) => {
                    update({ registrationOpen: checked });
                    void api("/api/admin/settings", { method: "PATCH", body: JSON.stringify({ registrationOpen: checked }) })
                        .then(() => setNotice("已保存"))
                        .catch((cause) => setNotice(cause instanceof Error ? cause.message : "保存失败"));
                }} />
                <span className="text-sm">允许新用户注册</span>
            </div>
            <Field label="注册赠送积分">
                <Input type="number" min={0} className="max-w-[180px]" value={mail.signupCredits} onChange={(event) => update({ signupCredits: Math.max(0, Number(event.target.value) || 0) })} />
            </Field>
        </SectionCard>
        <SectionCard title="QQ 邮箱 SMTP">
            <div className="grid gap-4 sm:grid-cols-2">
                <Field label="SMTP 服务器"><Input value={mail.host} placeholder="smtp.qq.com" onChange={(event) => update({ host: event.target.value })} /></Field>
                <Field label="端口"><Input type="number" value={mail.port} placeholder="465" onChange={(event) => update({ port: Math.trunc(Number(event.target.value) || 465) })} /></Field>
                <Field label="发信邮箱"><Input value={mail.user} placeholder="yourname@qq.com" onChange={(event) => update({ user: event.target.value })} /></Field>
                <Field label="授权码"><Input type="password" value={pass} placeholder={mail.hasPass ? "已保存，输入新授权码可替换" : "QQ 邮箱设置里生成的授权码"} onChange={(event) => setPass(event.target.value)} /></Field>
                <Field label="发件人名称"><Input value={mail.from} placeholder="默认与发信邮箱一致" onChange={(event) => update({ from: event.target.value })} /></Field>
            </div>
            <div className="flex flex-wrap items-center gap-2">
                <Input className="max-w-[240px]" value={testTo} placeholder="发送测试邮件到…" onChange={(event) => setTestTo(event.target.value)} />
                <Button type="button" variant="outline" disabled={busy} onClick={() => void sendTest()}>发送测试邮件</Button>
            </div>
        </SectionCard>
        <div className="flex items-center gap-3">
            <Button type="button" disabled={busy} onClick={() => void save()}>{busy ? "保存中…" : "保存设置"}</Button>
            {notice ? <span className="text-xs text-muted-foreground">{notice}</span> : null}
        </div>
    </div>;
}

/* ---------------- 支付设置（易支付） ---------------- */

type PaymentSettings = { gateway: string; pid: string; hasKey: boolean };

export function ConfigAdminPayment() {
    const [payment, setPayment] = useState<PaymentSettings | null>(null);
    const [key, setKey] = useState("");
    const [notice, setNotice] = useState("");
    const [busy, setBusy] = useState(false);

    const load = useCallback(async () => {
        try {
            const data = await api<{ settings: { payment: PaymentSettings } }>("/api/admin/settings");
            setPayment(data.settings.payment);
        } catch (cause) { setNotice(cause instanceof Error ? cause.message : "加载失败"); }
    }, []);
    useEffect(() => { void load(); }, [load]);

    const save = async () => {
        if (!payment) return;
        setBusy(true);
        try {
            await api("/api/admin/settings", { method: "PATCH", body: JSON.stringify({ payment: { ...payment, key: key || undefined } }) });
            setKey("");
            setNotice("已保存");
            await load();
        } catch (cause) { setNotice(cause instanceof Error ? cause.message : "保存失败"); }
        finally { setBusy(false); }
    };

    if (!payment) return <p className="text-sm text-muted-foreground">加载中…</p>;

    const update = (patch: Partial<PaymentSettings>) => setPayment({ ...payment, ...patch });

    return <div className="w-full space-y-5">
        <SectionCard title="易支付">
            <div className="grid gap-4 sm:grid-cols-2">
                <Field label="网关地址"><Input value={payment.gateway} placeholder="https://pay.example.com" onChange={(event) => update({ gateway: event.target.value })} /></Field>
                <Field label="商户号（PID）"><Input value={payment.pid} onChange={(event) => update({ pid: event.target.value })} /></Field>
                <Field label="商户密钥"><Input type="password" value={key} placeholder={payment.hasKey ? "已保存，输入新密钥可替换" : "易支付后台的商户密钥"} onChange={(event) => setKey(event.target.value)} /></Field>
            </div>
        </SectionCard>
        <div className="flex items-center gap-3">
            <Button type="button" disabled={busy} onClick={() => void save()}>{busy ? "保存中…" : "保存设置"}</Button>
            {notice ? <span className="text-xs text-muted-foreground">{notice}</span> : null}
        </div>
    </div>;
}
