import { useCallback, useEffect, useMemo, useState } from "react";
import { LoaderCircle, X } from "lucide-react";
import { useAuthStore } from "@workbench/stores/use-auth-store";
import { ListEmpty } from "@workbench/components/ui/list-empty";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";

type HistoryRecord = { id: string; model: string; prompt: string; count: number; cost: number; createdAt: number; email?: string; images: { url: string }[] };

function formatTime(value: number) {
    return new Date(value).toLocaleString("zh-CN", { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

/** 渠道分组前缀（group::model）不展示给用户。 */
function shortModel(model: string) {
    const index = model.lastIndexOf("::");
    return index >= 0 ? model.slice(index + 2) : model;
}

type Tile = { key: string; url: string; record: HistoryRecord; index: number; total: number };

/** 与素材（提示词中心）完全相同的分栏断点。 */
const breakpoints = [
    ["(min-width: 80rem)", 4],
    ["(min-width: 64rem)", 3],
    ["(min-width: 40rem)", 2],
] as const;

function useColumnCount() {
    const [columnCount, setColumnCount] = useState(2);
    useEffect(() => {
        const queries = breakpoints.map(([query, count]) => [window.matchMedia(query), count] as const);
        const update = () => setColumnCount(queries.find(([query]) => query.matches)?.[1] ?? 1);
        update();
        queries.forEach(([query]) => query.addEventListener("change", update));
        return () => queries.forEach(([query]) => query.removeEventListener("change", update));
    }, []);
    return columnCount;
}

function HistoryCard({ tile, showEmail, onOpen }: { tile: Tile; showEmail: boolean; onOpen: () => void }) {
    const [state, setState] = useState<"loading" | "loaded" | "failed">("loading");
    const record = tile.record;
    if (state === "failed") return null;
    return (
        <article className="prompt-card group relative overflow-hidden rounded-lg">
            <button
                type="button"
                aria-label={record.prompt || "查看生成图片"}
                className={cn("block w-full cursor-pointer text-left", state === "loading" && "aspect-[3/4] animate-pulse bg-stone-200 dark:bg-stone-800")}
                onClick={onOpen}
            >
                <img
                    src={tile.url}
                    alt={record.prompt || "生成图片"}
                    loading="lazy"
                    className={cn("block h-auto w-full transition-opacity duration-300", state === "loading" && "opacity-0")}
                    onLoad={() => setState("loaded")}
                    onError={() => setState("failed")}
                />
            </button>
            {tile.total > 1 ? (
                <span className="pointer-events-none absolute right-2 top-2 rounded bg-black/55 px-1.5 py-0.5 text-[11px] leading-4 text-white backdrop-blur">
                    {tile.index + 1}/{tile.total}
                </span>
            ) : null}
            <div className="pointer-events-none absolute inset-x-0 bottom-0 flex flex-col gap-2 bg-gradient-to-t from-black/75 via-black/40 to-transparent p-3 pt-10 opacity-0 transition-opacity duration-200 group-focus-within:opacity-100 group-hover:opacity-100">
                <h2 className="line-clamp-2 text-sm font-semibold text-white">{record.prompt || "（无提示词）"}</h2>
                <p className="pointer-events-auto line-clamp-1 text-[11px] leading-4 text-white/80">
                    {shortModel(record.model)} · {formatTime(record.createdAt)} · {record.cost} 积分{showEmail && record.email ? ` · ${record.email}` : ""}
                </p>
            </div>
        </article>
    );
}

export default function HistoryPage() {
    const user = useAuthStore((state) => state.user);
    const isAdmin = user?.role === "admin";
    const [scope, setScope] = useState<"mine" | "all">("mine");
    const [records, setRecords] = useState<HistoryRecord[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [preview, setPreview] = useState<{ url: string; title: string } | null>(null);
    const columnCount = useColumnCount();

    const load = useCallback(async () => {
        setLoading(true);
        setError("");
        try {
            const response = await fetch(isAdmin && scope === "all" ? "/api/admin/history" : "/api/history");
            const data = (await response.json()) as { ok?: boolean; records?: HistoryRecord[]; error?: string };
            if (!response.ok || data.ok === false) throw new Error(data.error || "加载失败");
            setRecords(data.records ?? []);
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "加载失败");
        } finally {
            setLoading(false);
        }
    }, [isAdmin, scope]);

    useEffect(() => {
        void load();
    }, [load]);

    useEffect(() => {
        if (!preview) return;
        const onKey = (event: KeyboardEvent) => {
            if (event.key === "Escape") setPreview(null);
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [preview]);

    // 一张图一张卡片，图片按自身比例完整展示，瀑布流分栏——和素材页一致。
    const tiles = useMemo<Tile[]>(
        () =>
            records.flatMap((record) => {
                const total = record.images.length;
                return record.images.map((image, index) => ({ key: `${record.id}:${index}`, url: image.url, record, index, total }));
            }),
        [records],
    );

    const columns = useMemo(() => Array.from({ length: columnCount }, (_, column) => tiles.filter((_, index) => index % columnCount === column)), [tiles, columnCount]);

    return (
        <div className="flex h-full flex-col overflow-hidden bg-background text-stone-800 dark:text-stone-100">
            <main className="min-h-0 flex-1 overflow-y-auto bg-background px-4 py-6 sm:px-6 lg:py-8 ">
                <div className="mx-auto max-w-7xl">
                    <header className="asset-toolbar" style={{ borderBottom: "none" }}>
                        <h1 className="asset-toolbar-title">生成历史</h1>
                        {isAdmin ? (
                            <div className="asset-toolbar-actions">
                                <div className="flex items-center gap-0.5 rounded-md border border-(--asset-border) p-0.5">
                                    <button
                                        type="button"
                                        aria-pressed={scope === "mine"}
                                        onClick={() => setScope("mine")}
                                        className={
                                            scope === "mine"
                                                ? "rounded px-3 py-1.5 text-xs font-medium bg-(--asset-accent) text-(--asset-accent-text)"
                                                : "rounded px-3 py-1.5 text-xs text-(--asset-secondary) hover:text-inherit"
                                        }
                                    >
                                        仅自己
                                    </button>
                                    <button
                                        type="button"
                                        aria-pressed={scope === "all"}
                                        onClick={() => setScope("all")}
                                        className={
                                            scope === "all"
                                                ? "rounded px-3 py-1.5 text-xs font-medium bg-(--asset-accent) text-(--asset-accent-text)"
                                                : "rounded px-3 py-1.5 text-xs text-(--asset-secondary) hover:text-inherit"
                                        }
                                    >
                                        全部用户
                                    </button>
                                </div>
                            </div>
                        ) : null}
                    </header>

                    {error ? <p className="mt-6 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">{error}</p> : null}

                    {loading ? (
                        <div className="mt-10 flex items-center justify-center gap-2 text-sm text-stone-500 dark:text-stone-400">
                            <LoaderCircle className="size-4 animate-spin" />
                            加载中…
                        </div>
                    ) : null}

                    {!loading && !tiles.length && !error ? <ListEmpty className="py-24" text={scope === "all" ? "还没有任何生成记录" : "还没有生成记录，去创作页生成一张试试"} /> : null}

                    {!loading && tiles.length ? (
                        <div className="mt-5 flex items-start gap-4">
                            {columns.map((column, index) => (
                                <div key={index} className="flex min-w-0 flex-1 flex-col gap-4">
                                    {column.map((tile) => (
                                        <HistoryCard key={tile.key} tile={tile} showEmail={scope === "all"} onOpen={() => setPreview({ url: tile.url, title: tile.record.prompt || "生成图片" })} />
                                    ))}
                                </div>
                            ))}
                        </div>
                    ) : null}
                </div>
            </main>

            {preview ? (
                <div role="dialog" aria-label="预览" className="fixed inset-0 z-[1300] grid place-items-center bg-black/80 p-6" onClick={() => setPreview(null)}>
                    <div className="relative max-h-full max-w-full" onClick={(event) => event.stopPropagation()}>
                        <img src={preview.url} alt={preview.title} className="max-h-[calc(100vh-6rem)] max-w-full rounded-lg object-contain" />
                        <div className="absolute inset-x-0 top-0 flex items-start justify-between gap-3 p-3">
                            <p className="min-w-0 flex-1 truncate rounded bg-black/45 px-2 py-1 text-xs text-white backdrop-blur">{preview.title}</p>
                            <div className="flex shrink-0 items-center gap-1.5">
                                <button
                                    type="button"
                                    onClick={() => setPreview(null)}
                                    className="grid size-8 place-items-center rounded bg-black/45 text-white backdrop-blur transition hover:bg-black/70"
                                    aria-label="关闭预览"
                                >
                                    <X className="size-4" />
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            ) : null}
        </div>
    );
}
