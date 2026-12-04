import { create } from "zustand";
import { clearStorageError } from "@workbench/services/storage/status";

export type AuthUser = { id: string; email: string; role: "admin" | "user"; status: string; createdAt: number };
export type AuthModalMode = "login" | "register" | "reset";

async function request<T>(url: string, init?: RequestInit): Promise<T> {
    const response = await fetch(url, {
        credentials: "same-origin",
        headers: init?.body ? { "content-type": "application/json" } : undefined,
        ...init,
    });
    const payload = await response.json().catch(() => ({ ok: false, error: "网络异常，请稍后重试" })) as { ok?: boolean; error?: string } & T;
    if (!response.ok || payload.ok === false) throw new Error(payload.error || "请求失败");
    return payload;
}

type AuthState = {
    user: AuthUser | null;
    balance: number;
    plan: { planId: string; planName: string } | null;
    ready: boolean;
    modal: AuthModalMode | null;
    profileOpen: boolean;
    rechargeOpen: boolean;
    pending: (() => void) | null;
    bootstrap: () => Promise<void>;
    openAuth: (mode?: AuthModalMode, pending?: () => void) => void;
    closeAuth: () => void;
    setProfileOpen: (open: boolean) => void;
    setRechargeOpen: (open: boolean) => void;
    login: (email: string, password: string) => Promise<void>;
    register: (input: { email: string; code: string; password: string; passwordConfirm: string }) => Promise<void>;
    sendCode: (email: string, purpose: "register" | "reset") => Promise<string | undefined>;
    resetPassword: (input: { email: string; code: string; password: string; passwordConfirm: string }) => Promise<void>;
    changePassword: (input: { currentPassword: string; password: string; passwordConfirm: string }) => Promise<void>;
    logout: () => Promise<void>;
    refreshBalance: () => Promise<void>;
    requireAuth: (action: () => void) => void;
};

export const useAuthStore = create<AuthState>((set, get) => ({
    user: null,
    balance: 0,
    plan: null,
    ready: false,
    modal: null,
    profileOpen: false,
    rechargeOpen: false,
    pending: null,
    bootstrap: async () => {
        try {
            const data = await request<{ user: AuthUser | null; balance?: number; plan?: { planId: string; planName: string } | null }>("/api/auth/me", { method: "GET" });
            set({ user: data.user, balance: data.balance ?? 0, plan: data.plan ?? null, ready: true });
        } catch {
            set({ user: null, balance: 0, plan: null, ready: true });
        }
    },
    openAuth: (mode = "login", pending) => set({ modal: mode, pending: pending ?? get().pending }),
    closeAuth: () => set({ modal: null, pending: null }),
    setProfileOpen: (open) => set({ profileOpen: open }),
    setRechargeOpen: (open) => set({ rechargeOpen: open }),
    login: async (email, password) => {
        const data = await request<{ user: AuthUser; balance: number }>("/api/auth/login", { method: "POST", body: JSON.stringify({ email, password }) });
        clearStorageError();
        set({ user: data.user, balance: data.balance ?? 0, plan: null, modal: null });
        const action = get().pending;
        set({ pending: null });
        action?.();
    },
    register: async (input) => {
        const data = await request<{ user: AuthUser; balance: number }>("/api/auth/register", { method: "POST", body: JSON.stringify(input) });
        clearStorageError();
        set({ user: data.user, balance: data.balance ?? 0, plan: null, modal: null });
        const action = get().pending;
        set({ pending: null });
        action?.();
    },
    sendCode: async (email, purpose) => {
        const data = await request<{ devCode?: string; delivered?: boolean }>("/api/auth/send-code", { method: "POST", body: JSON.stringify({ email, purpose }) });
        return data.devCode;
    },
    resetPassword: async (input) => {
        await request("/api/auth/reset-password", { method: "POST", body: JSON.stringify(input) });
        set({ modal: "login" });
    },
    changePassword: async (input) => {
        await request("/api/auth/change-password", { method: "POST", body: JSON.stringify(input) });
    },
    logout: async () => {
        await request("/api/auth/logout", { method: "POST" }).catch(() => undefined);
        set({ user: null, balance: 0, plan: null, profileOpen: false, rechargeOpen: false });
    },
    refreshBalance: async () => {
        if (!get().user) return;
        try {
            const data = await request<{ user: AuthUser | null; balance?: number; plan?: { planId: string; planName: string } | null }>("/api/auth/me", { method: "GET" });
            if (!data.user) { set({ user: null, balance: 0, plan: null }); return; }
            set({ balance: data.balance ?? 0, plan: data.plan ?? null });
        } catch { /* 余额刷新失败不打断界面 */ }
    },
    requireAuth: (action) => {
        if (get().user) { action(); return; }
        set({ pending: action });
        get().openAuth("login", action);
    },
}));
