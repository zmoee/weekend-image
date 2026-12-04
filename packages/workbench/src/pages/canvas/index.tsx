import { useEffect, useRef, useState } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router-dom";

import { useCanvasProjectActions } from "@workbench/hooks/use-canvas-project-actions";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import type { ScopeBinding } from "@infinite-canvas/plugin-sdk/runtime";

/**
 * 画布列表页已移除（侧边栏已能重命名/删除）。
 * 这里只保留首页「新建画布」跳过来的入口：创建后直接进入画布。
 */
export default function CanvasPage() {
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const mode = searchParams.get("mode");
    const auto = mode === "new" || mode === "recent";
    const agentQuery = auto ? `?${searchParams.toString()}` : "";
    const { scope, createProject } = useCanvasProjectActions(`canvas-entry:${searchParams.toString()}`);
    const hydrated = useCanvasStore((state) => state.hydrated);
    const opened = useRef<ScopeBinding | null>(null);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        if (!auto || !hydrated || !scope || opened.current === scope) return;
        opened.current = scope;
        void Promise.resolve().then(async () => {
            if (scope.signal.aborted) return;
            const recent = mode === "recent" ? useCanvasStore.getState().projects[0]?.id : undefined;
            const id = recent ?? await createProject(`周末生图 ${useCanvasStore.getState().projects.length + 1}`);
            if (scope.signal.aborted) return;
            if (id) navigate(`/canvas/${id}${agentQuery}`, { replace: true });
            else setFailed(true);
        });
    }, [agentQuery, auto, createProject, hydrated, mode, navigate, scope]);

    if (!auto) return <Navigate to="/" replace />;
    return <main className="flex h-full items-center justify-center bg-background text-sm text-stone-500">
        {failed ? "暂时无法新建画布，请返回重试。" : "正在打开画布..."}
    </main>;
}
