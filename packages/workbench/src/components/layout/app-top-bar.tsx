import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { CircleDollarSign, LogOut, Search } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { useAuthStore } from "@workbench/stores/use-auth-store";
import { UserAvatar } from "@workbench/components/ui/user-avatar";
import { PlanBadge } from "@workbench/components/ui/plan-badge";
import { tierOfPlan } from "@workbench/components/ui/plan-icon";

/** 通栏顶栏：左侧品牌区与侧栏同宽，搜索框从内容卡片左缘开始，右侧是积分与用户信息。 */
export function AppTopBar({ brand, actions }: { brand: ReactNode; actions: ReactNode }) {
    const navigate = useNavigate();
    const [keyword, setKeyword] = useState("");
    const user = useAuthStore((state) => state.user);
    const balance = useAuthStore((state) => state.balance);
    const plan = useAuthStore((state) => state.plan);
    const refreshBalance = useAuthStore((state) => state.refreshBalance);
    const openAuth = useAuthStore((state) => state.openAuth);
    const logout = useAuthStore((state) => state.logout);
    const tier = tierOfPlan(plan?.planId);
    // 余额胶囊常驻顶栏，定时刷新避免生成后显示旧值。
    useEffect(() => {
        if (!user) return;
        void refreshBalance();
        const timer = setInterval(() => void refreshBalance(), 30000);
        return () => clearInterval(timer);
    }, [user?.id, refreshBalance]);
    const submitSearch = (event: FormEvent) => {
        event.preventDefault();
        const query = keyword.trim();
        if (!query) return;
        navigate(`/prompts?q=${encodeURIComponent(query)}`);
    };
    return <header className="flex h-12 shrink-0 items-center bg-[#F2F2F2] pr-4 dark:bg-[#1E1E1E]">
        <div className="flex w-[220px] shrink-0 items-center gap-1.5 px-4">{brand}</div>
        <form onSubmit={submitSearch} className="flex h-9 w-full max-w-[560px] min-w-0 flex-1 items-center gap-2 rounded-lg bg-foreground/[0.05] px-3.5 transition focus-within:bg-foreground/[0.08]">
            <Search aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <input value={keyword} onChange={(event) => setKeyword(event.target.value)} aria-label="搜索素材" placeholder="搜索素材、提示词…"
                className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground" />
        </form>
        <div className="ml-auto flex shrink-0 items-center gap-2">
            {actions}
            {user ? <>
                {tier ? <span title={plan?.planName} className="flex h-8 items-center"><PlanBadge tier={tier} label={plan?.planName} className="h-8 w-auto" /></span> : null}
                <button type="button" title="个人中心" onClick={() => navigate("/profile")}
                    className="flex h-8 items-center gap-1.5 rounded-full border border-stone-200 bg-background/60 px-3 text-[13px] font-medium text-stone-800 transition hover:border-stone-400 dark:border-stone-700 dark:bg-white/5 dark:text-stone-100 dark:hover:border-stone-500">
                    <CircleDollarSign className="size-4 text-sky-500" />
                    <span className="tabular-nums">{balance.toLocaleString("zh-CN")}</span>
                    <span className="text-xs font-normal text-stone-500 dark:text-stone-400">积分</span>
                </button>
                <DropdownMenu.Root>
                    <DropdownMenu.Trigger asChild>
                        <button type="button" title="账户" aria-label="账户菜单" className="grid size-9 place-items-center rounded-full transition hover:bg-foreground/[0.05] data-[state=open]:bg-foreground/[0.07]">
                            <UserAvatar email={user.email} role={user.role} className="size-7 text-[11px]" />
                        </button>
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Portal>
                        <DropdownMenu.Content align="end" sideOffset={6} className="workbench-dialog z-[1000] min-w-36 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg">
                            <DropdownMenu.Item className="flex cursor-pointer items-center gap-2 rounded px-2.5 py-1.5 text-sm text-destructive outline-none data-highlighted:bg-accent"
                                onSelect={() => void logout()}>
                                <LogOut className="size-3.5" />退出登录
                            </DropdownMenu.Item>
                        </DropdownMenu.Content>
                    </DropdownMenu.Portal>
                </DropdownMenu.Root>
            </> : <Button type="button" size="sm" className="h-8 rounded-full px-3" onClick={() => openAuth("login")}>登录 / 注册</Button>}
        </div>
    </header>;
}
