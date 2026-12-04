import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { CircleUserRound, Ellipsis, LayoutGrid, MessageSquare, PenLine, Settings2 } from "lucide-react";
import { Dialog, DropdownMenu } from "radix-ui";
import type { PluginLayoutProps } from "@infinite-canvas/plugin-sdk";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { toast } from "sonner";
import { useConfigStore } from "@workbench/stores/use-config-store";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import type { CreateSession } from "@workbench/services/create/logs";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import type { CanvasProject } from "@workbench/stores/canvas/use-canvas-store";
import { useCreateSessionStore } from "@workbench/stores/use-create-session-store";
import { useAuthStore } from "@workbench/stores/use-auth-store";

const RECENT_LIMIT = 5;
const HISTORY_TAB_KEY = "workbench-sidebar-history-tab";

/** 侧边栏只用来展示创作对话与画布历史。 */
export function AppSidebar({ items }: Pick<PluginLayoutProps, "items">) {
    const { pathname, search } = useLocation();
    const sessions = useCreateSessionStore((state) => state.sessions);
    const hydrated = useCreateSessionStore((state) => state.hydrated);
    const projects = useCanvasStore((state) => state.projects);
    const projectsHydrated = useCanvasStore((state) => state.hydrated);
    const activeSession = new URLSearchParams(search).get("session");
    const navigate = useNavigate();
    const renameSession = useCreateSessionStore((state) => state.renameSession);
    const removeSession = useCreateSessionStore((state) => state.removeSession);
    const [renameTarget, setRenameTarget] = useState<CreateSession | null>(null);
    const [renameTitle, setRenameTitle] = useState("");
    const [deleteTarget, setDeleteTarget] = useState<CreateSession | null>(null);
    const [renameProject, setRenameProject] = useState<CanvasProject | null>(null);
    const [projectTitle, setProjectTitle] = useState("");
    const [deleteProject, setDeleteProject] = useState<CanvasProject | null>(null);
    const [busy, setBusy] = useState(false);
    // 创作对话 / 画布历史 用标签切换，不同时展开，选择记在本地。
    const [historyTab, setHistoryTab] = useState<"create" | "canvas">(() => {
        try { return localStorage.getItem(HISTORY_TAB_KEY) === "canvas" ? "canvas" : "create"; } catch { return "create"; }
    });
    const selectHistoryTab = (tab: "create" | "canvas") => {
        setHistoryTab(tab);
        try { localStorage.setItem(HISTORY_TAB_KEY, tab); } catch { /* 偏好不可写时只影响本次 */ }
    };
    const user = useAuthStore((state) => state.user);
    const openAuth = useAuthStore((state) => state.openAuth);

    useEffect(() => { void useCreateSessionStore.getState().load(); }, []);

    const saveRename = async () => {
        if (!renameTarget || busy || !renameTitle.trim()) return;
        setBusy(true);
        try {
            await renameSession(renameTarget.id, renameTitle);
            toast.success("对话已重命名", workbenchMessageOptions.success);
            setRenameTarget(null);
        } catch (error) {
            console.error("[sidebar] rename session", error);
            toast.error("对话未能重命名，请重试。", workbenchMessageOptions.error);
        } finally {
            setBusy(false);
        }
    };
    const confirmRemove = async () => {
        if (!deleteTarget || busy) return;
        setBusy(true);
        try {
            await removeSession(deleteTarget.id);
            toast.success("对话已删除", workbenchMessageOptions.success);
            if (activeSession === deleteTarget.id) navigate("/");
            setDeleteTarget(null);
        } catch (error) {
            console.error("[sidebar] remove session", error);
            toast.error("对话未能删除，请重试。", workbenchMessageOptions.error);
        } finally {
            setBusy(false);
        }
    };
    const saveProjectRename = async () => {
        if (!renameProject || busy || !projectTitle.trim()) return;
        setBusy(true);
        try {
            useCanvasStore.getState().renameProject(renameProject.id, projectTitle.trim());
            toast.success("画布已重命名", workbenchMessageOptions.success);
            setRenameProject(null);
        } catch (error) {
            console.error("[sidebar] rename project", error);
            toast.error("画布未能重命名，请重试。", workbenchMessageOptions.error);
        } finally {
            setBusy(false);
        }
    };
    const confirmRemoveProject = async () => {
        if (!deleteProject || busy) return;
        setBusy(true);
        try {
            await useCanvasStore.getState().deleteProjects([deleteProject.id]);
            toast.success("画布已删除", workbenchMessageOptions.success);
            if (pathname === `/canvas/${deleteProject.id}`) navigate("/");
            setDeleteProject(null);
        } catch (error) {
            console.error("[sidebar] remove project", error);
            toast.error("画布未能删除，请重试。", workbenchMessageOptions.error);
        } finally {
            setBusy(false);
        }
    };

    return <>
    <aside className="flex w-[220px] shrink-0 flex-col overflow-hidden">
        <div className="shrink-0 px-2">
            <Button type="button" className="h-10 w-full gap-2 rounded-lg" onClick={() => navigate("/")}><PenLine className="size-4" />创作</Button>
        </div>
        <nav aria-label="主导航" className="mt-2 shrink-0 space-y-0.5 px-2">
            {items.map((item) => <Link key={item.id} to={item.to} aria-current={item.active ? "page" : undefined}
                className={cn("flex h-10 min-w-0 items-center gap-2.5 rounded-lg px-2 text-sm text-muted-foreground transition-colors duration-200 hover:bg-foreground/[0.045] hover:text-foreground [&>span]:min-w-0 [&>span]:truncate [&_svg]:size-4",
                    item.active && "bg-foreground/[0.07] font-medium text-foreground")}>
                {item.label}
            </Link>)}
            <button type="button" onClick={() => user ? navigate("/profile") : openAuth("login")} aria-current={pathname === "/profile" ? "page" : undefined}
                className={cn("flex h-10 w-full min-w-0 items-center gap-2.5 rounded-lg px-2 text-sm text-muted-foreground transition-colors duration-200 hover:bg-foreground/[0.045] hover:text-foreground",
                    pathname === "/profile" && "bg-foreground/[0.07] font-medium text-foreground")}>
                <CircleUserRound className="size-4" />
                <span className="min-w-0 flex-1 truncate text-left">个人中心</span>
            </button>
            {user?.role === "admin" ? <button type="button" onClick={() => useConfigStore.getState().openConfigDialog(false)}
                className="flex h-10 w-full min-w-0 items-center gap-2.5 rounded-lg px-2 text-sm text-muted-foreground transition-colors duration-200 hover:bg-foreground/[0.045] hover:text-foreground">
                <Settings2 className="size-4" />
                <span className="min-w-0 flex-1 truncate text-left">设置</span>
            </button> : null}
        </nav>
        <div className="thin-scrollbar min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        <div className="mt-3 px-2 text-xs font-medium text-muted-foreground">历史</div>
        <div role="tablist" aria-label="历史类型" className="mt-3 grid grid-cols-2 gap-0.5 rounded-lg bg-foreground/[0.05] p-0.5">
            {(["create", "canvas"] as const).map((tab) => <button key={tab} type="button" role="tab" aria-selected={historyTab === tab}
                onClick={() => selectHistoryTab(tab)}
                className={cn("flex h-7 min-w-0 items-center justify-center gap-1.5 rounded-md px-2 text-xs transition-colors duration-200",
                    historyTab === tab ? "bg-background font-medium text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>
                {tab === "create" ? <MessageSquare className="size-3.5 shrink-0 opacity-70" /> : <LayoutGrid className="size-3.5 shrink-0 opacity-70" />}
                <span className="truncate">{tab === "create" ? "创作对话" : "画布历史"}</span>
            </button>)}
        </div>
        <div className="mt-1 space-y-0.5">
        {historyTab === "create" ? (!hydrated ? <Empty>加载中…</Empty> : sessions.length ? sessions.slice(0, RECENT_LIMIT).map((session) => <div key={session.id} className="group relative">
                <Link to={`/create?session=${encodeURIComponent(session.id)}`}
                    className={cn("flex h-8 items-center gap-2 rounded-md px-2 pr-7 text-sm text-muted-foreground transition hover:bg-foreground/[0.045] hover:text-foreground",
                        session.id === activeSession && "bg-foreground/[0.07] font-medium text-foreground")}>
                    <span className="min-w-0 flex-1 truncate">{session.title || "新对话"}</span>
                </Link>
                <DropdownMenu.Root>
                    <DropdownMenu.Trigger asChild>
                        <button type="button" aria-label={`更多操作：${session.title || "新对话"}`}
                            className="absolute right-1 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded text-muted-foreground opacity-55 transition hover:bg-foreground/[0.08] hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100">
                            <Ellipsis className="size-4" />
                        </button>
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Portal>
                        <DropdownMenu.Content align="end" sideOffset={4} className="workbench-dialog z-[1000] min-w-32 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg">
                            <DropdownMenu.Item className="cursor-pointer rounded px-2.5 py-1.5 text-sm outline-none data-highlighted:bg-accent" onSelect={() => { setRenameTarget(session); setRenameTitle(session.title || "新对话"); }}>重命名</DropdownMenu.Item>
                            <DropdownMenu.Item className="cursor-pointer rounded px-2.5 py-1.5 text-sm text-destructive outline-none data-highlighted:bg-accent" onSelect={() => setDeleteTarget(session)}>删除</DropdownMenu.Item>
                        </DropdownMenu.Content>
                    </DropdownMenu.Portal>
                </DropdownMenu.Root>
            </div>) : <Empty>暂无对话</Empty>)
            : (!projectsHydrated ? <Empty>加载中…</Empty> : projects.length ? projects.slice(0, RECENT_LIMIT).map((project) => <div key={project.id} className="group relative">
                <Link to={`/canvas/${encodeURIComponent(project.id)}`}
                    className={cn("flex h-8 items-center gap-2 rounded-md px-2 pr-7 text-sm text-muted-foreground transition hover:bg-foreground/[0.045] hover:text-foreground",
                        pathname === `/canvas/${project.id}` && "bg-foreground/[0.07] font-medium text-foreground")}>
                    <span className="min-w-0 flex-1 truncate">{project.title || "未命名画布"}</span>
                </Link>
                <DropdownMenu.Root>
                    <DropdownMenu.Trigger asChild>
                        <button type="button" aria-label={`更多操作：${project.title || "未命名画布"}`}
                            className="absolute right-1 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded text-muted-foreground opacity-55 transition hover:bg-foreground/[0.08] hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100">
                            <Ellipsis className="size-4" />
                        </button>
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Portal>
                        <DropdownMenu.Content align="end" sideOffset={4} className="workbench-dialog z-[1000] min-w-32 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg">
                            <DropdownMenu.Item className="cursor-pointer rounded px-2.5 py-1.5 text-sm outline-none data-highlighted:bg-accent" onSelect={() => { setRenameProject(project); setProjectTitle(project.title || "未命名画布"); }}>重命名</DropdownMenu.Item>
                            <DropdownMenu.Item className="cursor-pointer rounded px-2.5 py-1.5 text-sm text-destructive outline-none data-highlighted:bg-accent" onSelect={() => setDeleteProject(project)}>删除</DropdownMenu.Item>
                        </DropdownMenu.Content>
                    </DropdownMenu.Portal>
                </DropdownMenu.Root>
            </div>) : <Empty>暂无画布</Empty>)}
        </div>
        </div>
    </aside>
    <Dialog.Root open={Boolean(renameTarget)} onOpenChange={(open) => { if (!open && !busy) setRenameTarget(null); }}>
        <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 z-[1100] bg-black/45" />
            <Dialog.Content className="fixed left-1/2 top-1/2 z-[1100] w-[min(420px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-xl border bg-popover p-5 text-popover-foreground shadow-xl outline-none">
                <Dialog.Title className="text-base font-semibold">重命名对话</Dialog.Title>
                <Dialog.Description className="mt-1 text-sm text-muted-foreground">修改后的名称会显示在侧栏和对话历史中。</Dialog.Description>
                <Input className="mt-4" aria-label="对话名称" value={renameTitle} autoFocus onChange={(event) => setRenameTitle(event.target.value)}
                    onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) void saveRename(); if (event.key === "Escape" && !busy) setRenameTarget(null); }} />
                <footer className="mt-5 flex justify-end gap-2">
                    <Button type="button" variant="outline" disabled={busy} onClick={() => setRenameTarget(null)}>取消</Button>
                    <Button type="button" disabled={busy || !renameTitle.trim()} onClick={() => void saveRename()}>{busy ? "保存中…" : "保存"}</Button>
                </footer>
            </Dialog.Content>
        </Dialog.Portal>
    </Dialog.Root>
    <Dialog.Root open={Boolean(deleteTarget)} onOpenChange={(open) => { if (!open && !busy) setDeleteTarget(null); }}>
        <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 z-[1100] bg-black/45" />
            <Dialog.Content className="fixed left-1/2 top-1/2 z-[1100] w-[min(420px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-xl border bg-popover p-5 text-popover-foreground shadow-xl outline-none">
                <Dialog.Title className="text-base font-semibold">删除对话？</Dialog.Title>
                <Dialog.Description className="mt-2 break-words text-sm text-muted-foreground [overflow-wrap:anywhere]">{`“${deleteTarget?.title || "新对话"}”及其中的全部记录将被永久删除，此操作无法撤销。`}</Dialog.Description>
                <footer className="mt-5 flex justify-end gap-2">
                    <Button type="button" variant="outline" disabled={busy} onClick={() => setDeleteTarget(null)}>取消</Button>
                    <Button type="button" variant="destructive" disabled={busy} onClick={() => void confirmRemove()}>{busy ? "删除中…" : "确认删除"}</Button>
                </footer>
            </Dialog.Content>
        </Dialog.Portal>
    </Dialog.Root>
    <Dialog.Root open={Boolean(renameProject)} onOpenChange={(open) => { if (!open && !busy) setRenameProject(null); }}>
        <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 z-[1100] bg-black/45" />
            <Dialog.Content className="fixed left-1/2 top-1/2 z-[1100] w-[min(420px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-xl border bg-popover p-5 text-popover-foreground shadow-xl outline-none">
                <Dialog.Title className="text-base font-semibold">重命名画布</Dialog.Title>
                <Dialog.Description className="mt-1 text-sm text-muted-foreground">修改后的名称会显示在侧栏和画布中。</Dialog.Description>
                <Input className="mt-4" aria-label="画布名称" value={projectTitle} autoFocus onChange={(event) => setProjectTitle(event.target.value)}
                    onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) void saveProjectRename(); if (event.key === "Escape" && !busy) setRenameProject(null); }} />
                <footer className="mt-5 flex justify-end gap-2">
                    <Button type="button" variant="outline" disabled={busy} onClick={() => setRenameProject(null)}>取消</Button>
                    <Button type="button" disabled={busy || !projectTitle.trim()} onClick={() => void saveProjectRename()}>{busy ? "保存中…" : "保存"}</Button>
                </footer>
            </Dialog.Content>
        </Dialog.Portal>
    </Dialog.Root>
    <Dialog.Root open={Boolean(deleteProject)} onOpenChange={(open) => { if (!open && !busy) setDeleteProject(null); }}>
        <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 z-[1100] bg-black/45" />
            <Dialog.Content className="fixed left-1/2 top-1/2 z-[1100] w-[min(420px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-xl border bg-popover p-5 text-popover-foreground shadow-xl outline-none">
                <Dialog.Title className="text-base font-semibold">删除画布？</Dialog.Title>
                <Dialog.Description className="mt-2 break-words text-sm text-muted-foreground [overflow-wrap:anywhere]">{`“${deleteProject?.title || "未命名画布"}”及其中的全部内容将被永久删除，此操作无法撤销。`}</Dialog.Description>
                <footer className="mt-5 flex justify-end gap-2">
                    <Button type="button" variant="outline" disabled={busy} onClick={() => setDeleteProject(null)}>取消</Button>
                    <Button type="button" variant="destructive" disabled={busy} onClick={() => void confirmRemoveProject()}>{busy ? "删除中…" : "确认删除"}</Button>
                </footer>
            </Dialog.Content>
        </Dialog.Portal>
    </Dialog.Root>
    </>;
}

function Empty({ children }: { children: React.ReactNode }) {
    return <p className="px-2 py-1.5 text-xs text-muted-foreground/60">{children}</p>;
}
