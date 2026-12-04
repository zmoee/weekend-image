import { StorageError } from "@infinite-canvas/shared/storage-data";

let error: StorageError | null = null;
const listeners = new Set<() => void>();
export function reportStorageError(reason: unknown) {
    error = reason instanceof StorageError ? reason : new StorageError("STORAGE_UNAVAILABLE");
    listeners.forEach((listener) => listener());
}
export function getStorageError() { return error; }
/** 连接恢复后清掉旧的错误状态，避免提示常驻。 */
export function clearStorageError() {
    if (!error) return;
    error = null;
    listeners.forEach((listener) => listener());
}
export function subscribeStorageError(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
