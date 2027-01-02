/** 详情页代码没到时的灰块从哪一刻等起（performance.now()）。详情页第一次画时还在，接着它数门槛，灰块不断（BUB-820）。 */
export const detailOpening: { since?: number } = {}
