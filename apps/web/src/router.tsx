import { PluginPageView } from "@infinite-canvas/workbench/components/plugins/plugin-contributions";
import { RequireAuth } from "@infinite-canvas/workbench/components/auth/require-auth";
import { createBrowserRouter, Navigate, Outlet, useSearchParams } from "react-router-dom";

import { AnalyticsTracker } from "@/components/layout/analytics-tracker";
import UserLayout from "@infinite-canvas/workbench/layouts/user-layout";
import HistoryPage from "@infinite-canvas/workbench/pages/history";
import CanvasPage from "@infinite-canvas/workbench/pages/canvas";
import CanvasProjectPage from "@infinite-canvas/workbench/pages/canvas/project";
import CreatePage from "@infinite-canvas/workbench/pages/create";
import HomePage from "@infinite-canvas/workbench/pages/home";
import NotFound from "@infinite-canvas/workbench/pages/not-found";
import PromptsPage from "@infinite-canvas/workbench/pages/prompts";
import ProfilePage from "@infinite-canvas/workbench/pages/profile";

// 创作的空状态与首页重复，没有会话或生成参数时直接回首页。
function CreateRoute() {
    const [params] = useSearchParams();
    if (!params.get("session") && !params.get("prompt") && !params.get("run")) return <Navigate to="/" replace />;
    return <CreatePage />;
}

export const router = createBrowserRouter([
    {
        element: (
            <UserLayout>
                <AnalyticsTracker />
                <Outlet />
            </UserLayout>
        ),
        children: [
            { path: "/extensions/:pageId", element: <PluginPageView /> },
            { path: "/", element: <HomePage /> },
            { path: "/create/history", element: <Navigate to="/" replace /> },
            { path: "/create", element: <RequireAuth><CreateRoute /></RequireAuth> },
            { path: "/history", element: <RequireAuth><HistoryPage /></RequireAuth> },
            { path: "/prompts", element: <RequireAuth><PromptsPage /></RequireAuth> },
            { path: "/profile", element: <RequireAuth><ProfilePage /></RequireAuth> },
            { path: "/recharge", element: <Navigate to="/profile" replace /> },
            { path: "/canvas", element: <RequireAuth><CanvasPage /></RequireAuth> },
            { path: "/canvas/:id", element: <RequireAuth><CanvasProjectPage /></RequireAuth> },
            { path: "*", element: <NotFound /> },
        ],
    },
]);
