import type { PlanTier } from "./plan-icon";

/** 用户提供的“等级”横幅 SVG（viewBox 0 0 2776 1024），按套餐换色并在横幅内写名称。 */
const PALETTES: Record<PlanTier, { main: string; light: string; dark: string; mid: string; pale: string }> = {
    basic: { main: "#0EA5E9", light: "#38BDF8", dark: "#0284C7", mid: "#7DD3FC", pale: "#E0F2FE" },
    pro: { main: "#8B5CF6", light: "#A78BFA", dark: "#7C3AED", mid: "#C4B5FD", pale: "#EDE9FE" },
    flagship: { main: "#F59E0B", light: "#FBBF24", dark: "#D97706", mid: "#FCD34D", pale: "#FEF3C7" },
};

const TIER_LABEL: Record<PlanTier, string> = { basic: "基础版", pro: "专业版", flagship: "旗舰版" };

export function PlanBadge({ tier, label, className = "" }: { tier: PlanTier; label?: string; className?: string }) {
    const c = PALETTES[tier];
    const text = label || TIER_LABEL[tier];
    return <svg viewBox="0 0 2776 1024" className={className} role="img" aria-label={text} xmlns="http://www.w3.org/2000/svg">
        <path d="M713.76 114.976h1683.52a378.656 378.656 0 0 1 379.648 379.648 378.688 378.688 0 0 1-379.648 379.68h-1683.52A378.72 378.72 0 0 1 334.08 494.624c0-208.256 169.248-379.648 379.68-379.648z" fill={c.main} />
        <path d="M1876.64 114.976h-1162.88A378.72 378.72 0 0 0 334.08 494.624a378.72 378.72 0 0 0 379.68 379.68h739.808L1876.64 114.976z" fill={c.light} />
        <path d="M646.528 1024L0 316.736 256 0h778.848l256 316.736L646.528 1024z" fill={c.dark} />
        <path d="M71.584 314.592l574.912 629.184L1219.264 314.592l-208.256-260.352H282.016L71.584 314.592z" fill={c.main} />
        <path d="M1219.264 314.592l-208.256-260.352H282.016L71.584 314.592h1147.68z" fill={c.light} />
        <path d="M646.528 943.744L1013.152 56.416l-2.176-2.176H282.016l-2.144 2.176 366.656 887.328z" fill={c.mid} />
        <path d="M646.528 54.24l-258.176 260.352h516.32l-258.144-260.352z" fill={c.pale} />
        <text x="1850" y="640" textAnchor="middle" fill="#FFFFFF" fontSize="380" fontWeight="700" fontFamily="system-ui, -apple-system, 'Segoe UI', sans-serif">{text}</text>
    </svg>;
}
