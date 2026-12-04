import { useEffect, useState } from "react";
import { Dialog } from "radix-ui";
import { KeyRound, LoaderCircle, Lock, Mail, Sparkles, X } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { useAuthStore, type AuthModalMode } from "@workbench/stores/use-auth-store";

const QQ_MAIL = /^[a-z0-9._%+-]+@(?:qq|foxmail)\.com$/i;

const titles: Record<AuthModalMode, string> = { login: "登录", register: "注册账号", reset: "重置密码" };
const subtitles: Record<AuthModalMode, string> = {
    login: "使用 QQ 邮箱和密码登录",
    register: "仅支持 QQ 邮箱，注册后即可开始创作",
    reset: "通过邮箱验证码重置密码",
};

function Field({ icon, label, children }: { icon: React.ReactNode; label: string; children: React.ReactNode }) {
    return <label className="block space-y-1.5">
        <span className="text-xs font-medium text-muted-foreground">{label}</span>
        <span className="relative block">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground">{icon}</span>
            {children}
        </span>
    </label>;
}

export function AuthModal() {
    const mode = useAuthStore((state) => state.modal);
    const close = useAuthStore((state) => state.closeAuth);
    const openAuth = useAuthStore((state) => state.openAuth);
    const login = useAuthStore((state) => state.login);
    const register = useAuthStore((state) => state.register);
    const sendCode = useAuthStore((state) => state.sendCode);
    const resetPassword = useAuthStore((state) => state.resetPassword);

    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [passwordConfirm, setPasswordConfirm] = useState("");
    const [code, setCode] = useState("");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const [cooldown, setCooldown] = useState(0);
    const [devCode, setDevCode] = useState("");

    useEffect(() => {
        setError("");
        setPassword("");
        setPasswordConfirm("");
        setCode("");
        setDevCode("");
    }, [mode]);

    useEffect(() => {
        if (cooldown <= 0) return;
        const timer = window.setTimeout(() => setCooldown((value) => value - 1), 1000);
        return () => window.clearTimeout(timer);
    }, [cooldown]);

    if (!mode) return null;
    const needsCode = mode !== "login";

    const checkEmail = () => {
        const value = email.trim();
        if (!value) { setError("请输入您的邮箱"); return false; }
        if (!QQ_MAIL.test(value)) { setError("仅支持 QQ 邮箱（@qq.com / @foxmail.com）"); return false; }
        return true;
    };

    const submitSendCode = async () => {
        if (!checkEmail()) return;
        setError("");
        setBusy(true);
        try {
            const dev = await sendCode(email.trim(), mode === "reset" ? "reset" : "register");
            setCooldown(60);
            setDevCode(dev ?? "");
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "验证码发送失败");
        } finally {
            setBusy(false);
        }
    };

    const submit = async () => {
        if (!checkEmail()) return;
        if (!password) { setError("请输入您的密码"); return; }
        if (needsCode && !code) { setError("请输入验证码"); return; }
        if (mode !== "login" && password !== passwordConfirm) { setError("两次输入的密码不一致"); return; }
        setError("");
        setBusy(true);
        try {
            if (mode === "login") await login(email.trim(), password);
            else if (mode === "register") await register({ email: email.trim(), code, password, passwordConfirm });
            else await resetPassword({ email: email.trim(), code, password, passwordConfirm });
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "操作失败，请稍后重试");
        } finally {
            setBusy(false);
        }
    };

    return <Dialog.Root open onOpenChange={(open) => { if (!open) close(); }}>
        <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 z-[1200] bg-black/50 backdrop-blur-sm" />
            <Dialog.Content aria-describedby={undefined}
                className="fixed left-1/2 top-1/2 z-[1200] w-[min(440px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-stone-200 bg-popover p-6 text-popover-foreground shadow-2xl outline-none dark:border-stone-800">
                <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3">
                        <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900">
                            <Sparkles className="size-5" />
                        </span>
                        <div>
                            <Dialog.Title className="text-lg font-semibold leading-tight">{titles[mode]}</Dialog.Title>
                            <p className="mt-0.5 text-xs text-muted-foreground">{subtitles[mode]}</p>
                        </div>
                    </div>
                    <button type="button" onClick={close} aria-label="关闭" className="grid size-8 place-items-center rounded-lg text-muted-foreground transition hover:bg-foreground/[0.06] hover:text-foreground"><X className="size-4" /></button>
                </div>

                <div className="mt-5 space-y-3">
                    <Field icon={<Mail className="size-4" />} label="QQ 邮箱">
                        <Input className="h-10 pl-9" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="请输入您的邮箱" autoComplete="email" inputMode="email" />
                    </Field>

                    {needsCode ? <Field icon={<KeyRound className="size-4" />} label="邮箱验证码">
                        <div className="flex gap-2">
                            <Input className="h-10 pl-9" value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="请输入验证码" inputMode="numeric" />
                            <Button type="button" variant="outline" className="h-10 shrink-0 px-3" disabled={busy || cooldown > 0} onClick={() => void submitSendCode()}>
                                {cooldown > 0 ? `${cooldown}s 后重发` : "发送验证码"}
                            </Button>
                        </div>
                    </Field> : null}

                    <Field icon={<Lock className="size-4" />} label={mode === "reset" ? "新密码" : "密码"}>
                        <Input className="h-10 pl-9" type="password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="请输入您的密码" autoComplete={mode === "login" ? "current-password" : "new-password"} />
                    </Field>

                    {mode !== "login" ? <Field icon={<Lock className="size-4" />} label="确认密码">
                        <Input className="h-10 pl-9" type="password" value={passwordConfirm} onChange={(event) => setPasswordConfirm(event.target.value)} placeholder="请再次输入密码" autoComplete="new-password" />
                    </Field> : null}

                    {devCode ? <p className="rounded-lg border border-dashed border-border bg-foreground/[0.03] px-3 py-2 text-xs text-muted-foreground">开发模式验证码：<span className="font-mono text-foreground">{devCode}</span></p> : null}
                    {error ? <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">{error}</p> : null}
                </div>

                <Button type="button" className="mt-5 h-11 w-full gap-2 rounded-xl text-sm" disabled={busy} onClick={() => void submit()}>
                    {busy ? <LoaderCircle className="size-4 animate-spin" /> : null}
                    {titles[mode]}
                </Button>

                <div className="mt-4 flex items-center justify-center gap-2 text-xs text-muted-foreground">
                    {mode !== "login" ? <button type="button" className="transition hover:text-foreground" onClick={() => openAuth("login")}>已有账号，去登录</button> : null}
                    {mode !== "login" ? <span className="text-muted-foreground/40">·</span> : null}
                    {mode !== "register" ? <button type="button" className="transition hover:text-foreground" onClick={() => openAuth("register")}>注册账号</button> : null}
                    {mode !== "reset" ? <span className="text-muted-foreground/40">·</span> : null}
                    {mode !== "reset" ? <button type="button" className="transition hover:text-foreground" onClick={() => openAuth("reset")}>忘记密码</button> : null}
                </div>
            </Dialog.Content>
        </Dialog.Portal>
    </Dialog.Root>;
}
