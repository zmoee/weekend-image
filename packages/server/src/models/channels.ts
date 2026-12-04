import type { ModelChannel } from "@infinite-canvas/shared/channels";
import { StorageError } from "@infinite-canvas/shared/storage-data";
import type { FsStorage } from "../storage/fs-storage.js";

export function publicChannels(channels: ModelChannel[]): ModelChannel[] {
    return channels.map((channel) => ({ ...channel, groups: channel.groups.map((group) => ({ ...group, apiKey: "", hasApiKey: Boolean(group.apiKey) })) }));
}

export async function saveChannels(storage: FsStorage, channels: ModelChannel[], clientId: string) {
    const previous = await storage.read<ModelChannel[]>("privateChannels", "channels");
    const value = mergeChannelSecrets(previous?.value ?? [], channels);
    await storage.save("privateChannels", "channels", value, clientId);
    return { channels: publicChannels(value) };
}

/** 页面只回传 hasApiKey 标记，真实密钥从上一版配置里补齐。 */
export function mergeChannelSecrets(previous: ModelChannel[], channels: ModelChannel[]): ModelChannel[] {
    return channels.map((channel) => ({ ...channel, groups: channel.groups.map((group) => {
        const saved = previous.find((item) => item.id === channel.id)?.groups.find((item) => item.id === group.id);
        if (!group.apiKey && group.hasApiKey && !saved?.apiKey) throw new StorageError("STORAGE_INVALID");
        return { ...group, apiKey: group.apiKey || (group.hasApiKey ? saved!.apiKey : ""), hasApiKey: undefined };
    }) }));
}

export async function findChannelGroup(storage: FsStorage, groupId: string) {
    const record = await storage.read<ModelChannel[]>("privateChannels", "channels");
    for (const channel of record?.value ?? []) {
        const group = channel.groups.find((item) => item.id === groupId);
        if (group) return { channel, group };
    }
    throw new Error("MODEL_CONFIG_MISSING");
}

/** 从给定的渠道数组里查分组（用户体系下渠道存在数据库，不再读工作区）。 */
export function findChannelGroupIn(channels: ModelChannel[], groupId: string) {
    for (const channel of channels) {
        const group = channel.groups.find((item) => item.id === groupId);
        if (group) return { channel, group };
    }
    throw new Error("MODEL_CONFIG_MISSING");
}
