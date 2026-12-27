// 点到的是人名、地名（BUB-564）时小卡怎么写：词头照卷面写，去掉所有格；卷面写法不是词头（Fuller 查到 full）时只留名字，不列释义。
export const nameSurfaceOf = (surface: string) => surface.replace(/['’]s?$/u, '')
export const isNameOnly = (surface: string, headword: string | undefined) => nameSurfaceOf(surface).toLowerCase() !== headword?.toLowerCase()
