import { useEffect, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useAuthStore } from "@workbench/stores/use-auth-store";

/** 需要登录的页面：未登录时回首页并弹出登录，登录成功后回到原页面。 */
export function RequireAuth({ children }: { children: ReactNode }) {
    const user = useAuthStore((state) => state.user);
    const ready = useAuthStore((state) => state.ready);
    const openAuth = useAuthStore((state) => state.openAuth);
    const navigate = useNavigate();
    const location = useLocation();
    useEffect(() => {
        if (!ready || user) return;
        const target = `${location.pathname}${location.search}`;
        openAuth("login", () => navigate(target, { replace: true }));
        navigate("/", { replace: true });
    }, [ready, user, openAuth, navigate, location.pathname, location.search]);
    if (!ready || !user) return null;
    return <>{children}</>;
}
