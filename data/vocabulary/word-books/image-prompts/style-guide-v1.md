# 獭獭背词配图风格准则 v1（草稿，待 Owner 定）

依据：逐张看了现有原创图集 eqb-original-svg-v1（1216 张，目录 app/public/vocabulary-assets/gaokao-frequency-v1/visuals/eqb-original-svg-v1/）里随机抽的 30 张，并统计了全部 SVG 的格式。这份准则只总结原图已有的做法，新画的图照它来。

## 一、一句话
白底黑线的手绘插画：一个场景只讲一个意思，人物、动作和关系一眼能看懂；几乎不出现文字；不用颜色，也不画装饰性背景。

## 二、画面
1. **线条**：纯黑描线（#000–#0A0A0A），粗细一致，换算到 300×250 画布约 5–8 px（实测多为 6–8），线端和拐角是圆头。线条干净利落，不画素描式的排线，也不抖笔。
2. **颜色**：黑白两色。实心黑块只用在头发、深色衣物、剪影、阴影小块这些地方。不用灰阶渐变，也不用彩色（原图偶尔有一点点颜色，新图不用）。
3. **背景**：白底，不加边框。背景只留 1–3 个交代地点的小道具，比如门框、地平线、货架、雨线、远处一排房子，其余留白。
4. **画幅**：横版，约 6:5（原图 77% 是 300×250）；主体占画面六到八成。
5. **人物**：现代东亚面孔的学生和普通大人。脸部简化：点状眼、短线眉、一笔嘴。表情要能读出来（惊讶、担心、开心）。衣着是日常的校服、卫衣、围裙等。身份靠道具和动作交代（围裙、听诊器、球衣），不靠夸张五官。不画真实名人，也不画品牌标志。

## 三、怎么表达意思（核心）
1. **一张图一个意思**：只画要教的那个义项，不画同一个词的其他意思。
2. **突出重点和关系**：关键动作或关键物放在画面中央，而且画得最大；其他人的视线、手势或身体朝向都指向它。
3. **具体词**画物本身或它的典型场景。比如 key 是开门时发现钥匙掉在地上，inside 是钥匙放在抽屉里面。
4. **抽象词**用这几种办法，按优先顺序：
   - 例句场景：把绑定例句里的动作画出来（however：天冷，戴着围巾也照样去徒步）。
   - 因果并排：左因右果（cause：暴雨落在山坡上，坡下的房子被淹）。
   - 想法泡：人物想的东西画在云形泡里（dream：读书的女孩想着自己做实验的样子）。
   - 对比：同一画面里放一个对照（patience：其他人看表跺脚，只有她安静地等）。
   - 空间关系：用位置和遮挡表达（inside、across、throughout）。
5. **避免认成别的词**：如果图的主体本身就是另一个更常见的词（地球仪、奖杯、灯泡、握手、问号、单个图标），只有当它是这个词的典型实例或典型场景时才可以用（jog 画跑步可以，competence 画奖章不行）。如果只是联想到的东西，就要换成带人物和动作的场景。
6. **和例句一致**：sentence-scene 图要和绑定的英文例句一字一句对得上（人数、动作、地点），不能多出例句里没有的关键动作。

## 四、文字
- 默认不出现文字、字母、数字和对白泡。
- 只有词义本身和语言或文字有关时才例外（accent、refer to、underline 这类），而且最多一个短对白泡，用英文。
- 想表达对话时，画张嘴说话的人加上一个空白对白泡，或者用手势来表示。

## 五、交付格式
- 最终文件：SVG，白底 `<rect>` 加黑色 `stroke` 路径，viewBox 300×250，路径越少越好。可以先出 1200×1000 的 PNG 线稿，再矢量化。
- 文件名：`<gaokaoEntryId>--<英文短语义 slug>.svg`，比如 `gaokao-frequency-0376-volunteer--volunteers-cleaning-park.svg`。放到 eqb-original-svg-v1 目录，不覆盖已有文件。
- 每张图配一句中文 alt：写看得见的画面加上教的义项，比如「几名穿志愿者背心的学生在公园捡垃圾，表示做志愿服务。」

## 六、通用英文提示词前缀（每条提示词开头都带上）
> Black-and-white hand-drawn line illustration in a clean children's-textbook style. Uniform solid black outlines with rounded line ends, white background, no color, no gray shading, no hatching; solid black only for hair and small dark areas. Simple friendly faces (dot eyes, short brows), modern East Asian students and adults in everyday clothes. One clear scene that shows a single meaning; the key action or object is large and centered, other figures look at or point to it. At most 2–3 small context props, no decorative background, no frame. No text, no letters, no numbers, no logos, no speech-bubble words. Landscape 6:5.
