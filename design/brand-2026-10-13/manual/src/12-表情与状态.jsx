// Paper「全科题库品牌 · 海獭」/「主题 13 · 规范手册」/ 画板「12 獭獭 · 表情与状态」（NUW-0），get_jsx inline-styles 导出。2026-11-14 复制进 src/ 当源头：图片地址已换成仓库里的相对路径（相对本目录），之后在这里改，source-0.5/ 留作对照。
// 2026-12-22 按 BRAND.md 第 133 条整页重写：原来的半身状态图停用，改成各页面自己的场景图。原稿见 git 历史和草案 0.11 的 PDF。
(() => {
  const PF = '"PingFangSC-Regular", "PingFang SC", system-ui, sans-serif'
  const PM = '"PingFangSC-Medium", "PingFang SC", system-ui, sans-serif'
  const PS = '"PingFangSC-Semibold", "PingFang SC", system-ui, sans-serif'
  const box = { boxSizing: 'border-box' }
  const body = { ...box, color: '#191D18', fontFamily: PF, fontSize: '13px', lineHeight: '175%' }
  const small = { ...box, color: '#60665C', fontFamily: PF, fontSize: '12px', lineHeight: '18px' }
  const tagText = { ...box, fontFamily: PM, fontSize: '12px', fontWeight: 500, lineHeight: '18px' }
  const Tag = ({ solid, children }) => (
    <div style={{ ...box, backgroundColor: solid ? '#2C6E56' : 'transparent', borderRadius: '4px', boxShadow: solid ? 'none' : 'inset 0 0 0 1px #D5DACF', flexShrink: 0, paddingInline: '7px' }}>
      <div style={{ ...tagText, color: solid ? '#FFFFFF' : '#60665C' }}>{children}</div>
    </div>
  )
  // 场景图是静止版，画布 640 × 400，和网页里的空白页同一套文件
  const SCENES = [
    ['draft', '草稿卷', '趴在石头上，看着一张白纸', '还没有草稿卷'],
    ['copybook', '字帖', '趴在石头上写字帖', '还没有字帖'],
    ['words', '生词本', '举着一张单词卡看，另一爪拎着一圈', '还没有收生词'],
    ['mistakes', '错题', '掀开一块石头往下看', '还没有错题'],
    ['listening', '听力', '戴着耳机漂在水上', '还没有听过的材料'],
    ['saved', '存好的东西', '坐在石头上，两爪合在胸前', '已保存的 PDF、还没做好的内容'],
    ['done', '今天做完了', '抱着石头仰躺着漂', '今天的词复习完了'],
    ['not-found', '没找到', '从卡片上沿探出来', '找题、查词、网址打错了'],
    ['wait', '要等好几秒', '漂着看书，隔一会儿翻一页', '整块地方在准备，比如录音'],
    ['boot', '打开网站', '标志从水里浮上来', '全站同一个开站画面'],
  ]
  const Cell = ([file, name, pose, where]) => (
    <div key={file} style={{ ...box, display: 'flex', flexDirection: 'column', width: '268px' }}>
      <div style={{ ...box, backgroundColor: '#F1F5F7', borderRadius: '12px', height: '180px', overflow: 'clip', position: 'relative' }}>
        <div style={{ ...box, backgroundImage: `url(../../../../app/public/brand/scenes/still/${file}.svg)`, backgroundPosition: file === 'not-found' ? '50% 62px' : '50%', backgroundRepeat: 'no-repeat', backgroundSize: file === 'not-found' ? '214px auto' : '268px auto', height: '180px' }} />
        {file === 'not-found' && <div style={{ ...box, backgroundColor: '#FFFFFF', borderRadius: '8px 8px 0 0', bottom: 0, boxShadow: '0 0 0 1px #E3E8DF', height: '41px', left: '16px', position: 'absolute', right: '16px' }} />}
      </div>
      <div style={{ ...box, alignItems: 'baseline', display: 'flex', gap: '8px', paddingTop: '10px' }}>
        <div style={{ ...box, color: '#191D18', fontFamily: PS, fontSize: '14px', fontWeight: 600, lineHeight: '20px' }}>{name}</div>
        <div style={{ ...box, color: '#2C6E56', fontFamily: '"Paper Mono", ui-monospace, monospace', fontSize: '12px', lineHeight: '20px' }}>{file}</div>
      </div>
      <div style={body}>{pose}</div>
      <div style={small}>{where}</div>
    </div>
  )
  const Head = ({ title, children }) => (
    <div style={{ ...box, alignItems: 'center', borderBottom: '1px solid #191D18', display: 'flex', gap: '10px', paddingBottom: '8px' }}>
      <div style={{ ...box, color: '#191D18', fontFamily: PS, fontSize: '13px', fontWeight: 600, letterSpacing: '0.08em', lineHeight: '16px' }}>{title}</div>
      {children}
    </div>
  )
  return (
    <div style={{ backgroundColor: '#FFFFFF', boxSizing: 'border-box', display: 'flex', flexDirection: 'column', fontSynthesis: 'none', height: '1132px', MozOsxFontSmoothing: 'grayscale', overflow: 'clip', overflowWrap: 'anywhere', paddingBottom: '44px', paddingInline: '96px', paddingTop: '48px', WebkitFontSmoothing: 'antialiased', width: '1600px' }}>
      <div style={{ ...box, alignItems: 'center', borderBottom: '1px solid #E3E8DF', display: 'flex', flexShrink: 0, justifyContent: 'space-between', paddingBottom: '16px' }}>
        <div style={{ ...box, alignItems: 'center', display: 'flex', gap: '12px' }}>
          <div style={{ backgroundImage: 'url(../../logo/mint/mark.svg)', backgroundPosition: '50%', backgroundRepeat: 'no-repeat', backgroundSize: '100% 100%', boxSizing: 'border-box', flexShrink: 0, height: '20px', width: '31px' }} />
          <div style={{ ...box, color: '#60665C', fontFamily: PF, fontSize: '13px', letterSpacing: '0.04em', lineHeight: '16px' }}>
            视觉规范手册 · 草案 0.13
          </div>
        </div>
        <div style={{ ...box, color: '#60665C', fontFamily: PF, fontSize: '13px', letterSpacing: '0.04em', lineHeight: '16px' }}>
          06 獭獭
        </div>
      </div>
      <div style={{ ...box, display: 'flex', flexBasis: '0%', flexDirection: 'column', flexGrow: 1, gap: '26px', paddingBottom: '24px', paddingTop: '36px' }}>
        <div style={{ ...box, alignItems: 'end', display: 'flex', gap: '80px', justifyContent: 'space-between' }}>
          <div style={{ ...box, display: 'flex', flexDirection: 'column', flexShrink: 0, gap: '16px' }}>
            <div style={{ ...box, color: '#2C6E56', fontFamily: '"Inter", system-ui, sans-serif', fontSize: '13px', fontWeight: 600, letterSpacing: '0.12em', lineHeight: '16px' }}>
              06 · 獭獭
            </div>
            <div style={{ ...box, alignItems: 'center', display: 'flex', gap: '12px' }}>
              <div style={{ ...box, color: '#60665C', fontFamily: PS, fontSize: '13px', fontWeight: 600, letterSpacing: '0.08em', lineHeight: '16px' }}>
                界面里的獭獭
              </div>
              <Tag solid>已定 · 第 133 条</Tag>
            </div>
            <div style={{ ...box, color: '#191D18', fontFamily: '"Noto Serif SC", system-ui, sans-serif', fontSize: '40px', fontWeight: 700, lineHeight: '135%' }}>
              在哪一页，做哪一页的事。
            </div>
          </div>
          <div style={{ ...box, color: '#191D18', flexShrink: 0, fontFamily: PF, fontSize: '14px', lineHeight: '180%', width: '620px' }}>
            獭獭只在人本来就停下来的时候出现：整页是空的、没找到、今天做完了、要等好几秒、网站刚打开。没有夸张的表情，看它手边的东西和姿势就知道是哪一页。身体只有八种，道具、水面和石头另外拼上去。
          </div>
        </div>
        <div style={{ ...box, columnGap: '17px', display: 'grid', gridTemplateColumns: 'repeat(5, 268px)', rowGap: '22px' }}>
          {SCENES.map(Cell)}
        </div>
        <div style={{ ...box, display: 'flex', gap: '48px' }}>
          <div style={{ ...box, flexShrink: 0, width: '520px' }}>
            <Head title="出错不放獭獭，放贝壳"><Tag solid>已定 · 第 133 条</Tag></Head>
            <div style={{ ...box, display: 'flex', gap: '20px', paddingTop: '12px' }}>
              {[
                ['offline', '没连上', '贝壳合着。东西还在，点「重试」。'],
                ['gone', '已经不在了', '贝壳空了。卷子删了、分享停了，给一条回去的路。'],
              ].map(([file, name, text]) => (
                <div key={file} style={{ ...box, display: 'flex', flexBasis: 0, flexGrow: 1, gap: '12px' }}>
                  <div style={{ ...box, backgroundColor: '#F1F5F7', backgroundImage: `url(../../../../app/public/brand/scenes/still/${file}.svg)`, backgroundPosition: '50% 60%', backgroundRepeat: 'no-repeat', backgroundSize: '200px auto', borderRadius: '10px', flexShrink: 0, height: '104px', width: '124px' }} />
                  <div style={box}>
                    <div style={{ ...box, color: '#191D18', fontFamily: PS, fontSize: '13px', fontWeight: 600, lineHeight: '20px' }}>{name}</div>
                    <div style={{ ...body, fontSize: '12px', lineHeight: '165%' }}>{text}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div style={{ ...box, flexBasis: 0, flexGrow: 1 }}>
            <Head title="不出现的地方"><Tag solid>已定 · 第 133 条</Tag></Head>
            <div style={{ ...body, paddingTop: '10px' }}>
              做题、读卷、编辑的时候；页面里一小块空着，只写一句话；导出完成、结果卡、按钮和一行字的等待。一屏最多一只。
            </div>
          </div>
          <div style={{ ...box, flexBasis: 0, flexGrow: 1 }}>
            <Head title="原来的状态图"><Tag>停用 · 第 114、133 条</Tag></Head>
            <div style={{ ...body, paddingTop: '10px' }}>
              半身四张（找题中、递出结果、没找到、登录页探头）和仰躺抱石不再进空白页，文件留在 mascot/states/。致谢时刻递东西的三张 2026-12-22 换成新身体，正面看着你、两爪捧着递过来，72px 高。
            </div>
          </div>
        </div>
      </div>
      <div style={{ ...box, alignItems: 'center', borderTop: '1px solid #E3E8DF', display: 'flex', flexShrink: 0, justifyContent: 'space-between', paddingTop: '16px' }}>
        <div style={{ ...box, color: '#60665C', fontFamily: PF, fontSize: '12px', lineHeight: '16px' }}>
          出处：BRAND.md §4.2、§4.4、§4.7 · DESIGN.md §5 · 第 114、118、133 条 · 文件 app/public/brand/scenes/，脚本 scripts/brand/scenes.mjs
        </div>
        <div style={{ ...box, color: '#191D18', fontFamily: '"Inter", system-ui, sans-serif', fontSize: '13px', fontWeight: 500, lineHeight: '16px' }}>
          12
        </div>
      </div>
    </div>
  )
})()
