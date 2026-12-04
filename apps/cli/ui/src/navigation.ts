import { FileText, History } from "lucide-react";

export const navigationTools = [
    {
        slug: "history",
        label: "生成历史",
        icon: History,
    },
    {
        slug: "prompts",
        label: "素材",
        icon: FileText,
    },
] as const;
