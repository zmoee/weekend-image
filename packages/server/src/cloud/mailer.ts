import { logger } from "../utils/logger.js";

export type MailPurpose = "register" | "reset";

export type MailSettings = { host: string; port: number; user: string; pass: string; from: string };

type SettingsReader = { setting: (key: string, fallback?: string) => string };

/** 优先读后台配置，未配置时回退到环境变量。 */
export function mailSettings(store?: SettingsReader): MailSettings {
    const read = (key: string, env: string) => (store?.setting(key) || process.env[env] || "").trim();
    return {
        host: read("smtp_host", "CANVAS_SMTP_HOST"),
        port: Number(read("smtp_port", "CANVAS_SMTP_PORT")) || 465,
        user: read("smtp_user", "CANVAS_SMTP_USER"),
        pass: read("smtp_pass", "CANVAS_SMTP_PASS"),
        from: read("smtp_from", "CANVAS_SMTP_FROM") || read("smtp_user", "CANVAS_SMTP_USER"),
    };
}

export function mailConfigured(settings = mailSettings()) {
    return Boolean(settings.host && settings.user && settings.pass);
}

const labels: Record<MailPurpose, string> = { register: "注册账号", reset: "重置密码" };

/** 未配置 SMTP 时把验证码打到服务端日志，方便本地联调。 */
export async function sendCodeMail(email: string, code: string, purpose: MailPurpose, settings = mailSettings()) {
    const subject = `无限画布 · ${labels[purpose]}验证码`;
    const text = `你的验证码是 ${code}，10 分钟内有效。若非本人操作请忽略。`;
    if (!mailConfigured(settings)) {
        logger.warn(`[cloud] SMTP 未配置，${labels[purpose]}验证码（${email}）：${code}`);
        return { delivered: false };
    }
    const { default: nodemailer } = await import("nodemailer");
    const transport = nodemailer.createTransport({ host: settings.host, port: settings.port, secure: settings.port === 465, auth: { user: settings.user, pass: settings.pass } });
    await transport.sendMail({ from: settings.from, to: email, subject, text });
    return { delivered: true };
}

export async function sendTestMail(to: string, settings = mailSettings()) {
    if (!mailConfigured(settings)) throw new Error("SMTP 尚未配置");
    const { default: nodemailer } = await import("nodemailer");
    const transport = nodemailer.createTransport({ host: settings.host, port: settings.port, secure: settings.port === 465, auth: { user: settings.user, pass: settings.pass } });
    await transport.sendMail({ from: settings.from, to, subject: "无限画布 · SMTP 测试", text: "这是一封测试邮件，收到说明邮件配置可用。" });
}
