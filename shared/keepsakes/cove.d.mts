export type FlowerSpecies = { readonly key: string; readonly zh: string; readonly en: string; readonly sentence: string }

export declare const FLOWER_SPECIES: readonly FlowerSpecies[]

export declare function hashSeed(...parts: (string | number)[]): number
export declare function seededRandom(seed: number): () => number
export declare function flowerSpeciesIndex(coveSeed: string | number, id: string | number): number
export declare function flowerSpecies(coveSeed: string | number, id: string | number): FlowerSpecies
export declare function calendarDayNumber(day: string): number
export declare function seededOrder(seed: number, count: number): number[]
