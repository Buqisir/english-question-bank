/**
 * 草稿卷左栏的行走位：已升级成共享的走位钩子 shared-ui/useFlipItems.ts（全站过渡二期 BUB-500）。
 * 左栏固定走「移动」档（band 'small'，Owner 2026-11-20 定的手感），这里只是旧名字的出口。
 */
export { useFlipItems as useFlipRows, type FlipItemsOptions as FlipRowsOptions } from '../../shared-ui/useFlipItems.ts'
