// What the invented recording says, and when. No other module is needed to read it.

// `zh` has one entry for each spoken sentence. Text 2 carries a printed gloss, text 3 a line of the answer
// notes, and text 4 a word that is not what the recording says.
export const SCRIPTS = [
  { lines: ['M: Bright birds gather beside our quiet river every evening.'], zh: ['鸟儿每天傍晚聚在我们安静的河边。'] },
  { lines: ['W: My brother paints (油漆) old wooden boats.'], zh: ['我哥哥给旧木船刷漆（油漆）。'] },
  { lines: ['M: Please close the kitchen window before lunch.', '本段材料选自校园广播节目。'], zh: ['午饭前请关上厨房的窗户。'], notes: ['本段材料选自校园广播节目。'] },
  { lines: ['W: Travelers often buy worm bread near the station.'], said: ['Travelers often buy warm bread near the station.'], zh: ['旅客常在车站附近买热面包。'] },
  { lines: ['M: Our teacher keeps seven maps inside that drawer.'], zh: ['老师把七张地图放在那个抽屉里。'] },
  { lines: ['W: Clever foxes cross the frozen lake every winter.', 'M: Hunters rarely notice their small tracks.'], zh: ['聪明的狐狸每年冬天穿过结冰的湖。', '猎人很少注意到它们的小脚印。'] },
  { lines: ['M: Fresh apples cost less behind the old market.', 'W: Farmers bring them there after sunrise.'], zh: ['老市场后面的新鲜苹果更便宜。', '农民日出后把它们运到那里。'] },
  { lines: ['W: Young dancers practice upstairs until the bell rings.', 'M: Parents wait downstairs with their coats.'], zh: ['年轻的舞者在楼上练到铃响。', '家长拿着外套在楼下等。'] },
  { lines: ['M: This museum shows paintings from distant islands.', 'W: Visitors usually start with the largest room.'], zh: ['这家博物馆展出遥远岛屿的画作。', '参观者通常从最大的展厅开始。'] },
  { lines: ['W: Good evening, everyone, and welcome to our garden show.', 'Tonight we compare roses grown without any chemicals.'], zh: ['大家晚上好，欢迎来到我们的花园节目。', '今晚我们比较不用任何化学品种出的玫瑰。'] },
]
const WORD = 0.3
export const spokenLines = ({ lines, said }) => said ?? lines.filter(line => /[A-Za-z]/u.test(line)).map(line => line.replace(/^[MW]: /u, '').replace(/ ?\([^)]*\)/u, ''))

// One reading of texts 1–5, two of texts 6–10; two seconds between readings, three between texts.
export const SCHEDULE = (() => {
  let at = 2
  return SCRIPTS.map((script, index) => {
    const readings = Array.from({ length: index < 5 ? 1 : 2 }, () => {
      const start = at
      const words = spokenLines(script).flatMap((line, n) => line.split(' ').map((word, i, list) => {
        const start = at
        at = Number((at + WORD).toFixed(2))
        const end = at
        if (i === list.length - 1) at = Number((at + 0.2).toFixed(2))
        return { word: ` ${word}`, start, end, line: n }
      }))
      const end = words.at(-1).end
      at = Number((end + 2).toFixed(2))
      return { start, end, words }
    })
    at = Number((at + 1).toFixed(2))
    return { segmentId: `listening-text-${index + 1}`, readings }
  })
})()
