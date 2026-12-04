import { useState } from "react";

/** 管理员账号使用对应 QQ 头像；其他人用邮箱首字母兜底。 */
const ADMIN_QQ = "2117651552";

export function UserAvatar({ email, role, className = "" }: { email?: string; role?: string; className?: string }) {
    const [failed, setFailed] = useState(false);
    const qq = role === "admin" ? ADMIN_QQ : "";
    const src = qq && !failed ? `https://q1.qlogo.cn/g?b=qq&nk=${qq}&s=100` : "";
    if (src) {
        return <img src={src} alt="头像" referrerPolicy="no-referrer" className={`shrink-0 rounded-full object-cover ${className}`} onError={() => setFailed(true)} />;
    }
    return <span className={`grid shrink-0 place-items-center rounded-full bg-gradient-to-br from-stone-500 to-stone-700 font-medium text-white ${className}`}>{email?.slice(0, 1).toUpperCase() ?? "?"}</span>;
}
