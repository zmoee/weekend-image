import { useCallback, useEffect, useMemo, useState } from "react";
import { Dialog } from "radix-ui";
import { BadgeCheck, ChevronRight, Code2, Copy, Crown, Gem, KeyRound, List, LoaderCircle, RefreshCw, Trash2, Wallet } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { useAuthStore } from "@workbench/stores/use-auth-store";
import { AlipayLogo, WechatLogo } from "@workbench/components/ui/payment-logos";
import { UserAvatar } from "@workbench/components/ui/user-avatar";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { toast } from "sonner";

type LedgerEntry = { id: string; delta: number; type: string; balanceAfter?: number; memo?: string; ref?: string; createdAt: number };
type Order = { id: string; outTradeNo: string; amountFen: number; credits: number; status: string; kind?: string; planId?: string | null; createdAt: number; expiresAt?: number };
type Plan = { id: string; name: string; priceFen: number; days: number; dailyCredits: number; maxConcurrency: number; note: string };
type Subscription = { id: string; planId: string; planName: string; dailyCredits: number; maxConcurrency: number; startedAt: number; expiresAt: number; grantedTotal: number; nextGrantAt: number };
type PayMethod = "alipay" | "wxpay";
type PayTarget = { kind: "credits"; amountYuan: number } | { kind: "plan"; plan: Plan; amountFen: number };
type Quote = { mode: "new" | "renew" | "upgrade" | "downgrade"; amountFen: number; remainingDays: number };

const ledgerTypeText: Record<string, string> = { recharge: "充值到账", consume: "生成消耗", signup: "注册赠送", admin: "管理员调整", plan_daily: "套餐发放" };
const statusText: Record<string, string> = { pending: "待支付", paid: "已支付", closed: "已关闭", refunded: "已退款" };
const amountPresets = [10, 50, 100, 500, 1000];
const PAGE_SIZE = 10;
const planAccents = [
    { icon: BadgeCheck, color: "text-sky-600 dark:text-sky-400", tint: "bg-sky-500/[0.06] dark:bg-sky-500/[0.08]" },
    { icon: Gem, color: "text-violet-600 dark:text-violet-400", tint: "bg-violet-500/[0.06] dark:bg-violet-500/[0.08]" },
    { icon: Crown, color: "text-amber-600 dark:text-amber-400", tint: "bg-amber-500/[0.07] dark:bg-amber-500/[0.08]" },
];

function formatTime(value: number) {
    return new Date(value).toLocaleString("zh-CN", { hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function formatRemain(ms: number) {
    const total = Math.max(0, Math.floor(ms / 1000));
    return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

export default function ProfilePage() {
    const user = useAuthStore((state) => state.user);
    const refreshBalance = useAuthStore((state) => state.refreshBalance);
    const changePassword = useAuthStore((state) => state.changePassword);

    const [tab, setTab] = useState<"ledger" | "recharge" | "plans" | "apikey">("ledger");
    const [apiKey, setApiKey] = useState<string | null>(null);
    const [apiKeyBusy, setApiKeyBusy] = useState(false);
    const [entries, setEntries] = useState<LedgerEntry[]>([]);
    const [orders, setOrders] = useState<Order[]>([]);
    const [plans, setPlans] = useState<Plan[]>([]);
    const [subscription, setSubscription] = useState<Subscription | null>(null);
    const [configured, setConfigured] = useState(true);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [ledgerPage, setLedgerPage] = useState(1);
    const [orderPage, setOrderPage] = useState(1);
    const [amount, setAmount] = useState(50);
    const [busy, setBusy] = useState(false);
    const [syncing, setSyncing] = useState("");
    const [notice, setNotice] = useState("");
    const [quotes, setQuotes] = useState<Record<string, Quote>>({});
    const [payTarget, setPayTarget] = useState<PayTarget | null>(null);
    const [pendingOrder, setPendingOrder] = useState<{ order: Order; target: PayTarget; method: PayMethod } | null>(null);
    const [pendingBusy, setPendingBusy] = useState(false);
    const [now, setNow] = useState(Date.now());
    const [passwordOpen, setPasswordOpen] = useState(false);
    const [passwordForm, setPasswordForm] = useState({ currentPassword: "", password: "", passwordConfirm: "" });
    const [passwordBusy, setPasswordBusy] = useState(false);

    const load = useCallback(async () => {
        try {
            const [creditsRes, ordersRes, packagesRes, plansRes, subscriptionRes, apiKeyRes] = await Promise.all([
                fetch("/api/credits"),
                fetch("/api/orders"),
                fetch("/api/packages"),
                fetch("/api/plans"),
                fetch("/api/subscriptions"),
                fetch("/api/api-key"),
            ]);
            const creditsData = (await creditsRes.json()) as { entries?: LedgerEntry[] };
            const ordersData = (await ordersRes.json()) as { orders?: Order[] };
            const packagesData = (await packagesRes.json()) as { configured?: boolean };
            const plansData = (await plansRes.json()) as { plans?: Plan[] };
            const subscriptionData = (await subscriptionRes.json()) as { subscription?: Subscription | null };
            const apiKeyData = (await apiKeyRes.json()) as { key?: string };
            setEntries(creditsData.entries ?? []);
            setOrders(ordersData.orders ?? []);
            setConfigured(Boolean(packagesData.configured));
            setPlans(plansData.plans ?? []);
            setSubscription(subscriptionData.subscription ?? null);
            setApiKey(apiKeyData.key ?? null);
            setError("");
        } catch {
            setError("个人中心数据读取失败，请稍后重试");
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        void load();
        void refreshBalance();
    }, [load, refreshBalance]);

    useEffect(() => {
        if (!pendingOrder) return;
        setNow(Date.now());
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [pendingOrder]);

    // 每个套餐的报价：新开 / 续费 / 升级补差价 / 不可降级。剩余天数会变，所以定时重新取。
    useEffect(() => {
        if (!plans.length) return;
        let cancelled = false;
        const pull = async () => {
            const entries = await Promise.all(plans.map(async (plan) => {
                try {
                    const data = (await fetch(`/api/plans/quote?planId=${encodeURIComponent(plan.id)}`).then((r) => r.json())) as { quote?: Quote };
                    return [plan.id, data.quote ?? null] as const;
                } catch {
                    return [plan.id, null] as const;
                }
            }));
            if (cancelled) return;
            const next: Record<string, Quote> = {};
            for (const [id, quote] of entries) if (quote) next[id] = quote;
            setQuotes(next);
        };
        void pull();
        const timer = setInterval(() => { if (tab === "plans") void pull(); }, 60000);
        return () => { cancelled = true; clearInterval(timer); };
    }, [plans, subscription?.planId, tab]);

    const ledgerPages = Math.max(1, Math.ceil(entries.length / PAGE_SIZE));
    const orderPages = Math.max(1, Math.ceil(orders.length / PAGE_SIZE));
    const ledgerRows = useMemo(() => entries.slice((ledgerPage - 1) * PAGE_SIZE, ledgerPage * PAGE_SIZE), [entries, ledgerPage]);
    const orderRows = useMemo(() => orders.slice((orderPage - 1) * PAGE_SIZE, orderPage * PAGE_SIZE), [orders, orderPage]);
    const credits = Math.max(1, Math.trunc(Number(amount) || 0)) * 100;

    const planById = useMemo(() => new Map(plans.map((plan) => [plan.id, plan])), [plans]);

    const createOrder = async (target: PayTarget, method: PayMethod) => {
        setBusy(true);
        setNotice("");
        setError("");
        try {
            const body = target.kind === "plan" ? { planId: target.plan.id, method } : { amountYuan: target.amountYuan, method };
            const response = await fetch("/api/orders", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
            const data = (await response.json()) as { ok?: boolean; code?: string; payUrl?: string; error?: string; order?: Order };
            if (response.status === 409 && data.code === "ORDER_PENDING" && data.order) {
                setPendingOrder({ order: data.order, target, method });
                return;
            }
            if (!response.ok || !data.ok) throw new Error(data.error || "创建订单失败");
            if (data.payUrl) window.open(data.payUrl, "_blank", "noopener,noreferrer");
            setNotice("已打开支付页面，支付完成后回到本页点击「刷新」到账。");
            void load();
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "创建订单失败");
        } finally {
            setBusy(false);
        }
    };

    const startPay = (method: PayMethod) => {
        if (!payTarget) return;
        const target = payTarget;
        setPayTarget(null);
        void createOrder(target, method);
    };

    const continuePay = async () => {
        if (!pendingOrder) return;
        setPendingBusy(true);
        try {
            const response = await fetch(`/api/orders/${encodeURIComponent(pendingOrder.order.outTradeNo)}/pay`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ method: pendingOrder.method }),
            });
            const data = (await response.json()) as { ok?: boolean; payUrl?: string; error?: string };
            if (!response.ok || !data.ok) throw new Error(data.error || "继续支付失败");
            if (data.payUrl) window.open(data.payUrl, "_blank", "noopener,noreferrer");
            setPendingOrder(null);
            setNotice("已打开支付页面，支付完成后回到本页点击「刷新」到账。");
            void load();
        } catch (cause) {
            setPendingOrder(null);
            setError(cause instanceof Error ? cause.message : "继续支付失败");
            void load();
        } finally {
            setPendingBusy(false);
        }
    };

    const cancelPending = async () => {
        if (!pendingOrder) return;
        const { order, target, method } = pendingOrder;
        setPendingBusy(true);
        try {
            await fetch(`/api/orders/${encodeURIComponent(order.outTradeNo)}/cancel`, { method: "POST" });
            setPendingOrder(null);
            await load();
            await createOrder(target, method);
        } catch {
            setError("取消订单失败，请稍后重试");
            setPendingOrder(null);
        } finally {
            setPendingBusy(false);
        }
    };

    const sync = async (outTradeNo: string) => {
        setSyncing(outTradeNo);
        try {
            await fetch(`/api/orders/${encodeURIComponent(outTradeNo)}/sync`, { method: "POST" });
            await load();
            await refreshBalance();
        } finally {
            setSyncing("");
        }
    };

    const savePassword = async () => {
        setPasswordBusy(true);
        try {
            await changePassword(passwordForm);
            toast.success("密码已更新", workbenchMessageOptions.success);
            setPasswordOpen(false);
            setPasswordForm({ currentPassword: "", password: "", passwordConfirm: "" });
        } catch (cause) {
            toast.error(cause instanceof Error ? cause.message : "修改密码失败", workbenchMessageOptions.error);
        } finally {
            setPasswordBusy(false);
        }
    };


    const regenerateApiKey = async () => {
        setApiKeyBusy(true);
        try {
            const data = (await fetch("/api/api-key/regenerate", { method: "POST" }).then((r) => r.json())) as { key?: string };
            if (!data.key) throw new Error("生成失败");
            setApiKey(data.key);
            toast.success("已生成新的 API Key，旧 Key 已失效", workbenchMessageOptions.success);
        } catch {
            toast.error("生成 API Key 失败，请重试", workbenchMessageOptions.error);
        } finally {
            setApiKeyBusy(false);
        }
    };
    const removeApiKey = async () => {
        setApiKeyBusy(true);
        try {
            await fetch("/api/api-key", { method: "DELETE" });
            setApiKey(null);
            toast.success("API Key 已删除", workbenchMessageOptions.success);
        } catch {
            toast.error("删除失败，请重试", workbenchMessageOptions.error);
        } finally {
            setApiKeyBusy(false);
        }
    };
    const copyText = (text: string, message = "已复制") => {
        void navigator.clipboard.writeText(text).then(() => toast.success(message, workbenchMessageOptions.success));
    };

    const apiBase = `${window.location.origin}/v1`;
    const sampleKey = apiKey ?? "YOUR_API_KEY";
    const generationSample = [
        `curl ${apiBase}/images/generations \\`,
        '  -H "Content-Type: application/json" \\',
        `  -H "Authorization: Bearer ${sampleKey}" \\`,
        `  -d '{"model":"gpt-image-2.6","prompt":"一张极简产品海报","n":1,"async":true,"response_format":"url"}'`,
    ].join("\n");
    const editSample = [
        `curl ${apiBase}/images/edits \\`,
        `  -H "Authorization: Bearer ${sampleKey}" \\`,
        '  -F "model=gpt-image-2.6" \\',
        '  -F "prompt=改成深色夜间风格" \\',
        '  -F "n=1" \\',
        '  -F "response_format=url" \\',
        '  -F "image=@./reference.png"',
    ].join("\n");
    const taskSample = [
        `curl "${window.location.origin}/api/image-tasks?id=api_gen_任务ID" \\`,
        `  -H "Authorization: Bearer ${sampleKey}"`,
    ].join("\n");

    const remainMs = pendingOrder ? Math.max(0, (pendingOrder.order.expiresAt ?? 0) - now) : 0;
    const subscriptionDaysLeft = subscription ? Math.max(1, Math.ceil((subscription.expiresAt - Date.now()) / 86400000)) : 0;

    const comparisonRows = useMemo(() => {
        const rows: { label: string; values: string[] }[] = [];
        rows.push({ label: "价格", values: plans.map((plan) => `¥${(plan.priceFen / 100).toFixed(2)}`) });
        rows.push({ label: "每日套餐积分", values: plans.map((plan) => `${plan.dailyCredits} 积分`) });
        rows.push({ label: "套餐总积分（30 天）", values: plans.map((plan) => `${(plan.dailyCredits * plan.days).toLocaleString("zh-CN")} 积分`) });
        rows.push({ label: "每 1 元获得积分", values: plans.map((plan) => ((plan.dailyCredits * plan.days) / (plan.priceFen / 100)).toFixed(2)) });
        rows.push({
            label: "套餐折算单张成本",
            values: plans.map((plan) => {
                const total = plan.dailyCredits * plan.days;
                const low = ((plan.priceFen / 100) * 4) / total;
                const high = ((plan.priceFen / 100) * 10) / total;
                return `${low.toFixed(3)} – ${high.toFixed(3)} 元`;
            }),
        });
        rows.push({ label: "任务并发", values: plans.map((plan) => `${plan.maxConcurrency} 并发`) });
        rows.push({ label: "有效期", values: plans.map((plan) => `${plan.days} 天`) });
        rows.push({ label: "每日发放", values: plans.map(() => "每天 00:00 到账余额") });
        rows.push({ label: "积分归属", values: plans.map(() => "进入余额，永不过期") });
        rows.push({ label: "计费规则", values: plans.map(() => "按模型 4–10 积分/张") });
        return rows;
    }, [plans]);

    return (
        <div className="flex h-full flex-col overflow-hidden bg-background text-stone-900 dark:text-stone-100">
            <main className="min-h-0 flex-1 overflow-y-auto bg-background px-4 py-6 sm:px-6 lg:py-8">
                <div className="mx-auto w-full max-w-5xl">
                    <section>
                        <div className="flex flex-wrap items-center gap-4">
                            <UserAvatar email={user?.email} role={user?.role} className="size-12 text-lg" />
                            <div className="min-w-0">
                                <h1 className="truncate text-lg font-semibold">{user?.email}</h1>
                                <p className="mt-0.5 text-xs text-stone-500 dark:text-stone-400">注册于 {user ? new Date(user.createdAt).toLocaleDateString("zh-CN") : "-"}</p>
                            </div>
                            <div className="ml-auto flex items-center gap-2">
                                <Button type="button" variant="outline" size="sm" className="gap-1" onClick={() => setPasswordOpen((value) => !value)}>
                                    <KeyRound className="size-3.5" />修改密码
                                </Button>
                            </div>
                        </div>

                        {passwordOpen ? (
                            <div className="mt-4 grid gap-2 sm:grid-cols-3">
                                <Input aria-label="当前密码" type="password" placeholder="当前密码" value={passwordForm.currentPassword} onChange={(event) => setPasswordForm({ ...passwordForm, currentPassword: event.target.value })} />
                                <Input aria-label="新密码" type="password" placeholder="新密码" value={passwordForm.password} onChange={(event) => setPasswordForm({ ...passwordForm, password: event.target.value })} />
                                <div className="flex gap-2">
                                    <Input aria-label="确认新密码" type="password" placeholder="确认新密码" value={passwordForm.passwordConfirm} onChange={(event) => setPasswordForm({ ...passwordForm, passwordConfirm: event.target.value })} />
                                    <Button type="button" disabled={passwordBusy || !passwordForm.currentPassword || !passwordForm.password} onClick={() => void savePassword()}>{passwordBusy ? "保存中…" : "保存"}</Button>
                                </div>
                            </div>
                        ) : null}
                    </section>

                    <div role="tablist" aria-label="个人中心" className="hide-scrollbar mt-6 flex items-center gap-8 overflow-x-auto border-b border-stone-200 dark:border-stone-800">
                        {(
                            [
                                ["ledger", "积分明细", List],
                                ["recharge", "兑换充值", Wallet],
                                ["plans", "套餐订阅", Crown],
                                ["apikey", "API Key", Code2],
                            ] as const
                        ).map(([id, label, Icon]) => (
                            <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
                                className={tab === id
                                    ? "-mb-px flex shrink-0 whitespace-nowrap items-center gap-2 border-b-2 border-stone-900 pb-3 pt-2 text-sm font-medium text-stone-900 dark:border-stone-100 dark:text-stone-100"
                                    : "-mb-px flex shrink-0 whitespace-nowrap items-center gap-2 border-b-2 border-transparent pb-3 pt-2 text-sm text-stone-500 transition hover:text-stone-800 dark:text-stone-400 dark:hover:text-stone-200"}>
                                <Icon className="size-4" />
                                {label}
                            </button>
                        ))}
                    </div>

                    {error ? <p className="mt-5 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">{error}</p> : null}

                    {loading ? <div className="mt-10 flex items-center justify-center gap-2 text-sm text-stone-500 dark:text-stone-400"><LoaderCircle className="size-4 animate-spin" />加载中…</div> : null}

                    {!loading && tab === "ledger" ? (
                        <section className="mt-5 flex h-[min(520px,70dvh)] flex-col overflow-hidden rounded-xl border border-stone-200 dark:border-stone-800">
                            <div className="hidden shrink-0 grid-cols-[180px_120px_1fr_110px_100px] gap-3 border-b border-stone-200 px-5 py-2.5 text-xs text-stone-500 lg:grid dark:border-stone-800 dark:text-stone-400">
                                <span>时间</span><span>类型</span><span>说明</span><span className="text-right">积分</span><span className="text-right">余额</span>
                            </div>
                            <div className="min-h-0 flex-1 overflow-y-auto">
                                {ledgerRows.length ? (
                                    ledgerRows.map((entry) => (
                                        <div key={entry.id} className="grid grid-cols-2 items-center gap-2 border-b border-stone-100 px-5 py-3 text-sm last:border-b-0 lg:grid-cols-[180px_120px_1fr_110px_100px] dark:border-stone-800/60">
                                            <span className="text-xs text-stone-500 dark:text-stone-400">{formatTime(entry.createdAt)}</span>
                                            <span className="text-stone-700 dark:text-stone-300">{ledgerTypeText[entry.type] ?? entry.type}</span>
                                            <span className="col-span-2 min-w-0 truncate text-stone-600 lg:col-span-1 dark:text-stone-400">{entry.memo || entry.ref || "-"}</span>
                                            <span className={entry.delta > 0 ? "text-right font-semibold text-emerald-600 dark:text-emerald-400" : "text-right font-semibold text-red-600 dark:text-red-400"}>{entry.delta > 0 ? `+${entry.delta}` : entry.delta}</span>
                                            <span className="hidden text-right text-xs font-semibold tabular-nums text-stone-600 lg:block dark:text-stone-300">{entry.balanceAfter ?? "-"}</span>
                                        </div>
                                    ))
                                ) : (
                                    <p className="px-5 py-12 text-center text-sm text-stone-500 dark:text-stone-400">还没有积分记录</p>
                                )}
                            </div>
                            <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-stone-200 px-5 py-2.5 text-xs text-stone-500 dark:border-stone-800 dark:text-stone-400">
                                <span>第 {ledgerPage} / {ledgerPages} 页，共 {entries.length} 条</span>
                                <div className="flex items-center gap-2">
                                    <Button type="button" variant="outline" size="xs" disabled={ledgerPage <= 1} onClick={() => setLedgerPage((value) => Math.max(1, value - 1))}>上一页</Button>
                                    <Button type="button" variant="outline" size="xs" disabled={ledgerPage >= ledgerPages} onClick={() => setLedgerPage((value) => Math.min(ledgerPages, value + 1))}>下一页</Button>
                                </div>
                            </div>
                        </section>
                    ) : null}

                    {!loading && tab === "recharge" ? (
                        <div className="mt-5 space-y-6">
                            <section>
                                <h2 className="flex items-center gap-2 text-sm font-semibold"><Wallet className="size-4" />充值积分</h2>
                                <div className="mt-3 flex flex-wrap items-center gap-2">
                                    {amountPresets.map((value) => (
                                        <button key={value} type="button" aria-pressed={amount === value} onClick={() => setAmount(value)}
                                            className={amount === value ? "rounded-lg border border-stone-900 bg-stone-900 px-4 py-2 text-sm font-medium text-white dark:border-stone-100 dark:bg-stone-100 dark:text-stone-900" : "rounded-lg border border-stone-200 px-4 py-2 text-sm text-stone-600 transition hover:border-stone-400 dark:border-stone-700 dark:text-stone-300"}>
                                            {value} 元
                                        </button>
                                    ))}
                                    <Input aria-label="自定义充值金额" type="number" min={1} max={10000} value={amount} onChange={(event) => setAmount(Math.max(1, Math.min(10000, Math.trunc(Number(event.target.value) || 1))))} className="w-32" />
                                    <Button type="button" disabled={!configured || busy} onClick={() => setPayTarget({ kind: "credits", amountYuan: amount })}>
                                        {busy ? <><LoaderCircle className="size-4 animate-spin" />创建中…</> : "支付"}
                                    </Button>
                                </div>
                                <p className="mt-2 text-xs text-stone-500 dark:text-stone-400">1 元 = 100 积分，预计到账 <span className="font-medium text-stone-900 dark:text-stone-100">{credits}</span> 积分（15 分钟内未支付自动关闭）。</p>
                                {!configured ? <p className="mt-2 text-xs text-amber-600 dark:text-amber-400">充值暂未开通：配置易支付参数后自动启用。</p> : null}
                                {notice ? <p className="mt-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-600 dark:text-emerald-400">{notice}</p> : null}
                            </section>

                            <section>
                                <h2 className="flex items-center gap-2 text-sm font-semibold"><List className="size-4" />充值记录</h2>
                                <div className="mt-3 flex h-[min(420px,60dvh)] flex-col overflow-hidden rounded-xl border border-stone-200 dark:border-stone-800">
                                    <div className="hidden shrink-0 grid-cols-[170px_70px_1fr_90px_70px_70px_70px] gap-3 border-b border-stone-200 px-5 py-2.5 text-xs text-stone-500 lg:grid dark:border-stone-800 dark:text-stone-400">
                                        <span>时间</span><span>类型</span><span>订单号</span><span>金额</span><span className="text-right">积分</span><span>状态</span><span>操作</span>
                                    </div>
                                    <div className="min-h-0 flex-1 overflow-y-auto">
                                        {orderRows.length ? (
                                            orderRows.map((order) => (
                                                <div key={order.id} className="grid grid-cols-2 items-center gap-2 border-b border-stone-100 px-5 py-3 text-sm last:border-b-0 lg:grid-cols-[170px_70px_1fr_90px_70px_70px_70px] dark:border-stone-800/60">
                                                    <span className="text-xs text-stone-500 dark:text-stone-400">{formatTime(order.createdAt)}</span>
                                                    <span className="text-xs">{order.kind === "plan" ? <span className="rounded bg-violet-500/10 px-1.5 py-0.5 text-violet-600 dark:text-violet-400">套餐</span> : <span className="text-stone-500 dark:text-stone-400">积分</span>}</span>
                                                    <span className="min-w-0 truncate font-mono text-xs text-stone-500 dark:text-stone-400">{order.outTradeNo}</span>
                                                    <span className="text-right sm:text-left">¥{(order.amountFen / 100).toFixed(2)}</span>
                                                    <span className="hidden text-right lg:block">{order.kind === "plan" ? "—" : order.credits}</span>
                                                    <span className={order.status === "paid" ? "text-emerald-600 dark:text-emerald-400" : "text-stone-500 dark:text-stone-400"}>{statusText[order.status] ?? order.status}</span>
                                                    <span className="hidden lg:block">
                                                        {order.status === "pending" ? (
                                                            <Button type="button" variant="ghost" size="xs" className="gap-1" disabled={Boolean(syncing)} onClick={() => void sync(order.outTradeNo)}>
                                                                {syncing === order.outTradeNo ? <LoaderCircle className="size-3 animate-spin" /> : <RefreshCw className="size-3" />}刷新
                                                            </Button>
                                                        ) : null}
                                                    </span>
                                                </div>
                                            ))
                                        ) : (
                                            <p className="px-5 py-10 text-center text-sm text-stone-500 dark:text-stone-400">还没有订单记录</p>
                                        )}
                                    </div>
                                    <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-stone-200 px-5 py-2.5 text-xs text-stone-500 dark:border-stone-800 dark:text-stone-400">
                                        <span>第 {orderPage} / {orderPages} 页，共 {orders.length} 条</span>
                                        <div className="flex items-center gap-2">
                                            <Button type="button" variant="outline" size="xs" disabled={orderPage <= 1} onClick={() => setOrderPage((value) => Math.max(1, value - 1))}>上一页</Button>
                                            <Button type="button" variant="outline" size="xs" disabled={orderPage >= orderPages} onClick={() => setOrderPage((value) => Math.min(orderPages, value + 1))}>下一页</Button>
                                        </div>
                                    </div>
                                </div>
                            </section>
                        </div>
                    ) : null}

                    {!loading && tab === "plans" ? (
                        <div className="mt-5 space-y-6">
                            

                            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                                {plans.map((plan, index) => {
                                    const accent = planAccents[index % planAccents.length];
                                    const Icon = accent.icon;
                                    const isCurrent = subscription?.planId === plan.id;
                                    const quote = quotes[plan.id];
                                    const isDowngrade = !isCurrent && quote?.mode === "downgrade";
                                    const isUpgrade = !isCurrent && quote?.mode === "upgrade";
                                    const buttonLabel = isCurrent
                                        ? "续费 30 天"
                                        : isDowngrade
                                            ? "不可降级"
                                            : isUpgrade
                                                ? `升级 · 补 ¥${(quote.amountFen / 100).toFixed(2)}`
                                                : "选择套餐";
                                    return (
                                        <article key={plan.id} className={`flex flex-col rounded-2xl border bg-white/70 p-5 dark:bg-stone-900/40 ${isCurrent ? "border-emerald-500/60 ring-1 ring-emerald-500/30 dark:border-emerald-500/50" : "border-stone-200 dark:border-stone-800"}`}>
                                            <div className="flex items-center gap-2">
                                                <Icon className={`size-5 ${accent.color}`} />
                                                <span className="text-sm font-semibold">{plan.name}</span>
                                                {isCurrent ? <span className="ml-auto rounded-full bg-emerald-500/12 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-400">剩 {subscriptionDaysLeft} 天</span> : null}
                                            </div>
                                            <p className="mt-1 text-xs text-stone-500 dark:text-stone-400">{plan.note}</p>
                                            <div className="mt-3 flex items-baseline gap-1">
                                                <span className="text-3xl font-semibold tracking-tight tabular-nums">¥{(plan.priceFen / 100).toFixed(2)}</span>
                                                <span className="text-xs text-stone-500 dark:text-stone-400">/ {plan.days} 天</span>
                                            </div>
                                            <div className="mt-4 grid grid-cols-3 divide-x divide-stone-200 border-y border-stone-200 py-3 text-center dark:divide-stone-800 dark:border-stone-800">
                                                <div>
                                                    <p className="text-[11px] text-stone-500 dark:text-stone-400">每日积分</p>
                                                    <p className="mt-1 text-sm font-semibold tabular-nums">{plan.dailyCredits}</p>
                                                </div>
                                                <div>
                                                    <p className="text-[11px] text-stone-500 dark:text-stone-400">任务并发</p>
                                                    <p className="mt-1 text-sm font-semibold tabular-nums">{plan.maxConcurrency}</p>
                                                </div>
                                                <div>
                                                    <p className="text-[11px] text-stone-500 dark:text-stone-400">有效期</p>
                                                    <p className="mt-1 text-sm font-semibold tabular-nums">{plan.days} 天</p>
                                                </div>
                                            </div>
                                            <Button type="button" className="mt-4 w-full" disabled={!configured || busy || isDowngrade}
                                                onClick={() => setPayTarget({ kind: "plan", plan, amountFen: quote?.amountFen ?? plan.priceFen })}>
                                                {buttonLabel}
                                            </Button>
                                        </article>
                                    );
                                })}
                            </div>

                            <section className="overflow-x-auto rounded-2xl border border-stone-200 dark:border-stone-800">
                                <div className="min-w-[560px]">
                                <div className="grid grid-cols-4 border-b border-stone-200 dark:border-stone-800">
                                    <div className="flex items-center gap-2 px-4 py-3 text-sm font-semibold"><Crown className="size-4" />套餐对比</div>
                                    {plans.map((plan, index) => (
                                        <div key={plan.id} className={`border-l border-stone-200 px-4 py-3 text-center text-sm font-semibold dark:border-stone-800 ${planAccents[index % planAccents.length].tint}`}>{plan.name}</div>
                                    ))}
                                </div>
                                {comparisonRows.map((row, rowIndex) => (
                                    <div key={row.label} className={`grid grid-cols-4 border-b border-stone-100 last:border-b-0 dark:border-stone-800/60 ${rowIndex % 2 === 1 ? "bg-foreground/[0.025] dark:bg-white/[0.03]" : ""}`}>
                                        <div className="px-4 py-3 text-xs text-stone-500 dark:text-stone-400">{row.label}</div>
                                        {row.values.map((value, index) => (
                                            <div key={index} className="border-l border-stone-100 px-4 py-3 text-center text-xs text-stone-700 dark:border-stone-800/60 dark:text-stone-300">{value}</div>
                                        ))}
                                    </div>
                                ))}
                                </div>
                            </section>
                        </div>
                    ) : null}

                    {!loading && tab === "apikey" ? (
                        <div className="mt-5 space-y-5">
                            <section className="rounded-2xl border border-stone-200 bg-white/70 p-5 dark:border-stone-800 dark:bg-stone-900/40">
                                <h2 className="flex items-center gap-2 text-sm font-semibold"><KeyRound className="size-4" />当前 API Key</h2>
                                <div className="mt-3 flex flex-wrap items-center gap-2">
                                    <code className="min-w-0 flex-1 truncate rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 font-mono text-xs dark:border-stone-800 dark:bg-stone-950/40">{apiKey ?? "尚未生成，点击下方按钮创建"}</code>
                                    <Button type="button" variant="outline" size="sm" className="gap-1" disabled={!apiKey} onClick={() => apiKey && copyText(apiKey, "API Key 已复制")}><Copy className="size-3.5" />复制</Button>
                                </div>
                                <div className="mt-3 flex flex-wrap items-center gap-2">
                                    <Button type="button" size="sm" disabled={apiKeyBusy} onClick={() => void regenerateApiKey()}>{apiKeyBusy ? "处理中…" : apiKey ? "重新生成" : "生成 Key"}</Button>
                                    <Button type="button" variant="outline" size="sm" className="gap-1 text-destructive" disabled={apiKeyBusy || !apiKey} onClick={() => void removeApiKey()}><Trash2 className="size-3.5" />删除</Button>
                                    <span className="text-xs text-stone-500 dark:text-stone-400">重新生成后旧 Key 立即失效，请同步更新到第三方软件。</span>
                                </div>
                            </section>

                            <section className="rounded-2xl border border-stone-200 bg-white/70 p-5 dark:border-stone-800 dark:bg-stone-900/40">
                                <h2 className="flex items-center gap-2 text-sm font-semibold"><Code2 className="size-4" />API 地址</h2>
                                <div className="mt-3 flex flex-wrap items-center gap-2">
                                    <code className="min-w-0 flex-1 truncate rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 font-mono text-xs dark:border-stone-800 dark:bg-stone-950/40">{apiBase}</code>
                                    <Button type="button" variant="outline" size="sm" className="gap-1" onClick={() => copyText(apiBase, "API 地址已复制")}><Copy className="size-3.5" />复制</Button>
                                </div>
                                <p className="mt-2 text-xs text-stone-500 dark:text-stone-400">兼容 OpenAI 图片接口，使用 <code className="font-mono">Authorization: Bearer &lt;API Key&gt;</code> 认证，按生图单价从积分余额扣费。</p>
                            </section>

                            <section>
                                <h2 className="text-sm font-semibold">调用示例</h2>
                                <div className="mt-3 space-y-4">
                                    <ExampleCard title="图片生成" subtitle="POST /v1/images/generations"
                                        code={generationSample} onCopy={() => copyText(generationSample, "示例已复制")} />
                                    <ExampleCard title="参考图生图" subtitle="POST /v1/images/edits"
                                        code={editSample} onCopy={() => copyText(editSample, "示例已复制")} />
                                    <ExampleCard title="查询异步任务" subtitle="GET /api/image-tasks?id=task_id"
                                        code={taskSample} onCopy={() => copyText(taskSample, "示例已复制")} />
                                </div>
                            </section>
                        </div>
                    ) : null}

                </div>
            </main>

            <Dialog.Root open={Boolean(payTarget)} onOpenChange={(open) => { if (!open) setPayTarget(null); }}>
                <Dialog.Portal>
                    <Dialog.Overlay className="fixed inset-0 z-[1200] bg-black/45 backdrop-blur-sm" />
                    <Dialog.Content aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-[1200] w-[min(420px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-xl border bg-popover p-5 text-popover-foreground shadow-xl outline-none">
                        <Dialog.Title className="text-base font-semibold">选择支付方式</Dialog.Title>
                        <div className="mt-3 flex flex-wrap items-baseline gap-x-2 gap-y-1">
                            <span className="text-2xl font-semibold tabular-nums">¥{payTarget ? ((payTarget.kind === "plan" ? payTarget.amountFen : payTarget.amountYuan * 100) / 100).toFixed(2) : "0.00"}</span>
                            <span className="text-xs text-muted-foreground">
                                {payTarget?.kind === "plan" ? `${payTarget.plan.name} · 每天 ${payTarget.plan.dailyCredits} 积分 · ${payTarget.plan.days} 天` : `到账 ${payTarget?.kind === "credits" ? payTarget.amountYuan * 100 : 0} 积分`}
                            </span>
                        </div>
                        <div className="mt-5 space-y-2">
                            <button type="button" onClick={() => startPay("wxpay")}
                                className="group flex w-full items-center gap-3 rounded-xl border border-stone-200 p-3 text-left transition hover:border-emerald-500/60 hover:bg-emerald-500/[0.04] dark:border-stone-700 dark:hover:bg-emerald-500/[0.06]">
                                <WechatLogo className="size-7 shrink-0 text-[#07C160]" />
                                <span className="min-w-0 flex-1">
                                    <span className="block text-sm font-medium">微信支付</span>
                                    <span className="block text-xs text-muted-foreground">使用微信扫码完成支付</span>
                                </span>
                                <ChevronRight className="size-4 shrink-0 text-stone-400 transition group-hover:translate-x-0.5" />
                            </button>
                            <button type="button" onClick={() => startPay("alipay")}
                                className="group flex w-full items-center gap-3 rounded-xl border border-stone-200 p-3 text-left transition hover:border-sky-500/60 hover:bg-sky-500/[0.04] dark:border-stone-700 dark:hover:bg-sky-500/[0.06]">
                                <AlipayLogo className="size-7 shrink-0 text-[#1677FF]" />
                                <span className="min-w-0 flex-1">
                                    <span className="block text-sm font-medium">支付宝</span>
                                    <span className="block text-xs text-muted-foreground">使用支付宝扫码完成支付</span>
                                </span>
                                <ChevronRight className="size-4 shrink-0 text-stone-400 transition group-hover:translate-x-0.5" />
                            </button>
                        </div>
                        <footer className="mt-4 flex justify-end">
                            <Button type="button" variant="outline" onClick={() => setPayTarget(null)}>取消</Button>
                        </footer>
                    </Dialog.Content>
                </Dialog.Portal>
            </Dialog.Root>

            <Dialog.Root open={Boolean(pendingOrder)} onOpenChange={(open) => { if (!open && !pendingBusy) setPendingOrder(null); }}>
                <Dialog.Portal>
                    <Dialog.Overlay className="fixed inset-0 z-[1200] bg-black/45 backdrop-blur-sm" />
                    <Dialog.Content aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-[1200] w-[min(420px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-xl border bg-popover p-5 text-popover-foreground shadow-xl outline-none">
                        <Dialog.Title className="text-base font-semibold">有未支付的订单</Dialog.Title>
                        {pendingOrder ? (
                            <div className="mt-3 space-y-1 text-sm text-muted-foreground">
                                <p>订单号：<span className="break-all font-mono text-xs text-foreground">{pendingOrder.order.outTradeNo}</span></p>
                                <p>金额：<span className="text-foreground">¥{(pendingOrder.order.amountFen / 100).toFixed(2)}</span>{pendingOrder.target.kind === "plan" ? `（${pendingOrder.target.plan.name}）` : `（${pendingOrder.order.credits} 积分）`}</p>
                                <p>剩余有效时间：<span className={remainMs > 0 ? "text-foreground" : "text-destructive"}>{remainMs > 0 ? formatRemain(remainMs) : "已过期"}</span></p>
                            </div>
                        ) : null}
                        <p className="mt-3 text-xs text-muted-foreground">继续支付将打开原订单的收银台；取消订单后可以重新下单。</p>
                        <footer className="mt-5 flex justify-end gap-2">
                            <Button type="button" variant="outline" disabled={pendingBusy} onClick={() => void cancelPending()}>{pendingBusy ? "处理中…" : "取消订单"}</Button>
                            <Button type="button" disabled={pendingBusy || remainMs <= 0} onClick={() => void continuePay()}>{pendingBusy ? "处理中…" : "继续支付"}</Button>
                        </footer>
                    </Dialog.Content>
                </Dialog.Portal>
            </Dialog.Root>
        </div>
    );
}

function ExampleCard({ title, subtitle, code, onCopy }: { title: string; subtitle: string; code: string; onCopy: () => void }) {
    return <article className="overflow-hidden rounded-2xl border border-stone-200 bg-white/70 dark:border-stone-800 dark:bg-stone-900/40">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-stone-200 px-5 py-3 dark:border-stone-800">
            <div>
                <p className="text-sm font-semibold">{title}</p>
                <p className="mt-0.5 font-mono text-[11px] text-stone-500 dark:text-stone-400">{subtitle}</p>
            </div>
            <Button type="button" variant="ghost" size="xs" className="gap-1" onClick={onCopy}><Copy className="size-3" />复制</Button>
        </div>
        <pre className="overflow-x-auto px-5 py-4 text-[12px] leading-5 text-stone-700 dark:text-stone-300"><code>{code}</code></pre>
    </article>;
}
