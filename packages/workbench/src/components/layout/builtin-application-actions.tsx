import { Keyboard } from "lucide-react";
import { applicationActions } from "@infinite-canvas/plugin-sdk/builtin";
import { AnimatedThemeToggler } from "@workbench/components/ui/animated-theme-toggler";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { hostActions } from "@workbench/lib/canvas/host-actions";
import { builtinPlugin } from "@workbench/lib/plugins/registry";
import { useThemeStore } from "@workbench/stores/use-theme-store";

export const applicationActionClassName = "inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-stone-600 transition-colors hover:bg-black/5 hover:text-stone-950 disabled:cursor-not-allowed disabled:opacity-40 dark:text-stone-300 dark:hover:bg-white/10 dark:hover:text-white [&_svg]:size-4";

let registered = false;
export function registerBuiltinApplicationActions() {
    if (registered) return;
    registered = true;
    builtinPlugin.extensions.contribute(applicationActions, {
        id: "builtin:application-actions",
        value: {
            transform: ({ ctx, target, items }) => {
                if (target.region !== "status") return [...items];
                const theme = useThemeStore.getState().theme;
                const style = target.variant === "canvas" ? { color: canvasThemes[theme].node.text } : undefined;
                const themeTitle = theme === "dark" ? "切换到浅色主题" : "切换到深色主题";
                const canvasScope = target.canvasScope;
                return [
                    { id: "builtin:theme", type: "content", title: themeTitle, content: <AnimatedThemeToggler theme={theme} signal={ctx.scope.signal} onThemeChange={(next) => {
                        ctx.scope.signal.throwIfAborted();
                        useThemeStore.getState().setTheme(next);
                    }} className={applicationActionClassName} style={style} aria-label={themeTitle} title={themeTitle} /> },
                    ...items,
                    ...(canvasScope ? [
                        { id: "builtin:shortcuts", type: "action" as const, title: "快捷键", icon: <Keyboard className="size-4" />, run: () => hostActions.canvasOpenShortcuts(undefined, ctx.signal) },
                    ] : []),
                ];
            },
        },
    });
}
