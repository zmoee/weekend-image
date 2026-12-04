import { findGroupModel, type AiConfig } from "@workbench/stores/use-config-store";

/** 管理端为生图模型配置的单价（积分/张）；找不到模型时按 0 处理。 */
export function modelUnitPrice(config: AiConfig, model: string | undefined) {
    if (!model) return 0;
    return Math.max(0, Math.trunc(findGroupModel(config, model)?.model?.pricePerImage ?? 0));
}
