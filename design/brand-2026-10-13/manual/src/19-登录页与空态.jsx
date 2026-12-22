// Paper「全科题库品牌 · 海獭」/「主题 13 · 规范手册」/ 画板「19 应用示例 · 登录页与空态」（OO8-0），get_jsx inline-styles 导出。2026-11-14 复制进 src/ 当源头：图片地址已换成仓库里的相对路径（相对本目录），之后在这里改，source-0.5/ 留作对照。
(
    <div style={{ backgroundColor: '#FFFFFF', boxSizing: 'border-box', display: 'flex', flexDirection: 'column', fontSynthesis: 'none', height: '1132px', MozOsxFontSmoothing: 'grayscale', overflow: 'clip', overflowWrap: 'anywhere', paddingBottom: '44px', paddingInline: '96px', paddingTop: '48px', WebkitFontSmoothing: 'antialiased', width: '1600px' }}>
      <div style={{ alignItems: 'center', borderBottomColor: '#E3E8DF', borderBottomStyle: 'solid', borderBottomWidth: '1px', boxSizing: 'border-box', display: 'flex', flexShrink: '0', justifyContent: 'space-between', paddingBottom: '16px' }}>
        <div style={{ alignItems: 'center', boxSizing: 'border-box', display: 'flex', gap: '12px' }}>
          <div style={{ backgroundImage: 'url(../../logo/mint/mark.svg)', backgroundPosition: '50%', backgroundRepeat: 'no-repeat', backgroundSize: '100% 100%', boxSizing: 'border-box', flexShrink: 0, height: '20px', width: '31px' }} />
          <div style={{ boxSizing: 'border-box', color: '#60665C', fontFamily: '"PingFangSC-Regular", "PingFang SC", system-ui, sans-serif', fontSize: '13px', letterSpacing: '0.04em', lineHeight: '16px' }}>
            视觉规范手册 · 草案 0.12
          </div>
        </div>
        <div style={{ boxSizing: 'border-box', color: '#60665C', fontFamily: '"PingFangSC-Regular", "PingFang SC", system-ui, sans-serif', fontSize: '13px', letterSpacing: '0.04em', lineHeight: '16px' }}>
          08 应用示例
        </div>
      </div>
      <div style={{ boxSizing: 'border-box', display: 'flex', flexBasis: '0%', flexDirection: 'column', flexGrow: '1', gap: '48px', paddingBottom: '40px', paddingTop: '48px' }}>
        <div style={{ alignItems: 'end', boxSizing: 'border-box', display: 'flex', gap: '80px', justifyContent: 'space-between' }}>
          <div style={{ boxSizing: 'border-box', display: 'flex', flexDirection: 'column', flexShrink: '0', gap: '20px' }}>
            <div style={{ boxSizing: 'border-box', color: '#2C6E56', fontFamily: '"Inter", system-ui, sans-serif', fontSize: '13px', fontWeight: 600, letterSpacing: '0.12em', lineHeight: '16px' }}>
              08 · 应用示例
            </div>
            <div style={{ alignItems: 'center', boxSizing: 'border-box', display: 'flex', gap: '12px' }}>
              <div style={{ boxSizing: 'border-box', color: '#60665C', fontFamily: '"PingFangSC-Semibold", "PingFang SC", system-ui, sans-serif', fontSize: '13px', fontWeight: 600, letterSpacing: '0.08em', lineHeight: '16px' }}>
                登录页、空白、没找到、没连上
              </div>
              <div style={{ borderColor: '#D5DACF', borderRadius: '4px', borderStyle: 'solid', borderWidth: '1px', boxSizing: 'border-box', paddingInline: '7px' }}>
                <div style={{ boxSizing: 'border-box', color: '#60665C', fontFamily: '"PingFangSC-Medium", "PingFang SC", system-ui, sans-serif', fontSize: '12px', fontWeight: 500, lineHeight: '18px' }}>
                  登录页已上线 · 另三张等上线
                </div>
              </div>
            </div>
            <div style={{ boxSizing: 'border-box', color: '#191D18', fontFamily: '"Noto Serif SC", system-ui, sans-serif', fontSize: '40px', fontWeight: 700, lineHeight: '135%' }}>
              放进真页面，才算定。
            </div>
          </div>
          <div style={{ boxSizing: 'border-box', color: '#191D18', flexShrink: '0', fontFamily: '"PingFangSC-Regular", "PingFang SC", system-ui, sans-serif', fontSize: '14px', lineHeight: '180%', width: '620px' }}>
            登录页是 2026-11-17 换成平涂獭獭以后的样子，代码和线上同一版。另外三张是 2026-12-22 在本地站点实拍的真页面，用的是演示账号和准备上线的那版代码（第 133 条）。
          </div>
        </div>
        <div style={{ boxSizing: 'border-box', display: 'flex', gap: '24px' }}>
          {[
            ['../../evidence/login-2026-11-17-green.png', '登录页 · 08 雾海', '第 67、68、121、130 条 · 1440 × 900',
              '右半屏的雾海里潜着獭獭，品牌四色平涂、无描边，第一次打开时淡入。这只还是旧画法，等照新的身体重画。标语和表单区不放标志。'],
            ['../../evidence/states-2026-12-22/1-mistakes-empty.png', '整页空白 · 错题', '第 133 条 · 截取中间 740 × 462',
              '獭獭掀开一块石头往下看：这里找的是错题。图下面一句话说清楚现在有什么，再给一个能走的按钮。'],
            ['../../evidence/states-2026-12-22/2-search-not-found.png', '没找到 · 找题', '第 31、133 条 · 窄窗口 920 × 575',
              '从卡片后面探出头来，卡片上沿就是水面。下面写「没找到匹配。可以换个说法。」，再给「返回浏览」这条路。'],
            ['../../evidence/states-2026-12-22/3-offline.png', '没连上 · 整卷页', '第 133 条 · 截取中间 740 × 462',
              '合着的贝壳，不拿獭獭开玩笑。先说哪儿没打开，再说东西都没动，按钮就是「重试」。'],
          ].map(([src, name, meta, text]) => (
            <div key={name} style={{ boxSizing: 'border-box', display: 'flex', flexBasis: '0px', flexDirection: 'column', flexGrow: '1', gap: '10px' }}>
              <div style={{ borderRadius: '12px', boxShadow: '#E3E8DF 0px 0px 0px 1px', boxSizing: 'border-box', flexShrink: '0', height: '209px', overflow: 'clip' }}>
                <div style={{ backgroundImage: `url(${src})`, backgroundPosition: '50%', backgroundRepeat: 'no-repeat', backgroundSize: 'cover', boxSizing: 'border-box', height: '209px' }} />
              </div>
              <div style={{ boxSizing: 'border-box', color: '#191D18', fontFamily: '"PingFangSC-Semibold", "PingFang SC", system-ui, sans-serif', fontSize: '14px', fontWeight: 600, lineHeight: '20px' }}>{name}</div>
              <div style={{ boxSizing: 'border-box', color: '#191D18', fontFamily: '"PingFangSC-Regular", "PingFang SC", system-ui, sans-serif', fontSize: '13px', lineHeight: '175%' }}>{text}</div>
              <div style={{ boxSizing: 'border-box', color: '#60665C', fontFamily: '"PingFangSC-Regular", "PingFang SC", system-ui, sans-serif', fontSize: '12px', lineHeight: '18px' }}>{meta}</div>
            </div>
          ))}
        </div>
        <div style={{ boxSizing: 'border-box', display: 'flex', gap: '48px' }}>
          <div style={{ boxSizing: 'border-box', display: 'flex', flexBasis: '0px', flexDirection: 'column', flexGrow: '1' }}>
            <div style={{ alignItems: 'center', borderBottomColor: '#191D18', borderBottomStyle: 'solid', borderBottomWidth: '1px', boxSizing: 'border-box', display: 'flex', gap: '10px', paddingBottom: '8px' }}>
              <div style={{ boxSizing: 'border-box', color: '#191D18', fontFamily: '"PingFangSC-Semibold", "PingFang SC", system-ui, sans-serif', fontSize: '13px', fontWeight: 600, letterSpacing: '0.08em', lineHeight: '16px' }}>
                导出物
              </div>
              <div style={{ borderColor: '#D5DACF', borderRadius: '4px', borderStyle: 'solid', borderWidth: '1px', boxSizing: 'border-box', paddingInline: '7px' }}>
                <div style={{ boxSizing: 'border-box', color: '#60665C', fontFamily: '"PingFangSC-Medium", "PingFang SC", system-ui, sans-serif', fontSize: '12px', fontWeight: 500, lineHeight: '18px' }}>
                  提案 · §1.6、§3.2
                </div>
              </div>
            </div>
            <div style={{ borderBottomColor: '#E3E8DF', borderBottomStyle: 'solid', borderBottomWidth: '1px', boxSizing: 'border-box', display: 'flex', flexDirection: 'column', gap: '2px', paddingBlock: '10px' }}>
              <div style={{ boxSizing: 'border-box', color: '#60665C', fontFamily: '"PingFangSC-Semibold", "PingFang SC", system-ui, sans-serif', fontSize: '12px', fontWeight: 600, lineHeight: '18px' }}>
                靠排印说话
              </div>
              <div style={{ boxSizing: 'border-box', color: '#191D18', fontFamily: '"PingFangSC-Regular", "PingFang SC", system-ui, sans-serif', fontSize: '13px', lineHeight: '175%' }}>
                卷面和四款 PDF 不出现品牌色、不出现海獭；品牌只靠字体、版式和出版标记。
              </div>
            </div>
            <div style={{ boxSizing: 'border-box', display: 'flex', flexDirection: 'column', gap: '2px', paddingTop: '10px' }}>
              <div style={{ boxSizing: 'border-box', color: '#60665C', fontFamily: '"PingFangSC-Semibold", "PingFang SC", system-ui, sans-serif', fontSize: '12px', fontWeight: 600, lineHeight: '18px' }}>
                出版标记已定
              </div>
              <div style={{ boxSizing: 'border-box', color: '#191D18', fontFamily: '"PingFangSC-Regular", "PingFang SC", system-ui, sans-serif', fontSize: '13px', lineHeight: '175%' }}>
                配套解析 PDF 的页眉和卷头印「獭石试题解析」（第 131 条）。松烟绿 #596A58 不在色板里，换不换还没定。
              </div>
            </div>
          </div>
          <div style={{ boxSizing: 'border-box', display: 'flex', flexBasis: '0px', flexDirection: 'column', flexGrow: '1' }}>
            <div style={{ alignItems: 'center', borderBottomColor: '#191D18', borderBottomStyle: 'solid', borderBottomWidth: '1px', boxSizing: 'border-box', display: 'flex', gap: '10px', paddingBottom: '8px' }}>
              <div style={{ boxSizing: 'border-box', color: '#191D18', fontFamily: '"PingFangSC-Semibold", "PingFang SC", system-ui, sans-serif', fontSize: '13px', fontWeight: 600, letterSpacing: '0.08em', lineHeight: '16px' }}>
                试过、不放的
              </div>
              <div style={{ borderColor: '#2C6E56', borderRadius: '4px', borderStyle: 'solid', borderWidth: '1px', boxSizing: 'border-box', paddingInline: '7px' }}>
                <div style={{ boxSizing: 'border-box', color: '#2C6E56', fontFamily: '"PingFangSC-Medium", "PingFang SC", system-ui, sans-serif', fontSize: '12px', fontWeight: 500, lineHeight: '18px' }}>
                  Droid 定 · 第 50 条
                </div>
              </div>
            </div>
            <div style={{ borderBottomColor: '#E3E8DF', borderBottomStyle: 'solid', borderBottomWidth: '1px', boxSizing: 'border-box', display: 'flex', flexDirection: 'column', gap: '2px', paddingBlock: '10px' }}>
              <div style={{ boxSizing: 'border-box', color: '#60665C', fontFamily: '"PingFangSC-Semibold", "PingFang SC", system-ui, sans-serif', fontSize: '12px', fontWeight: 600, lineHeight: '18px' }}>
                首页欢迎
              </div>
              <div style={{ boxSizing: 'border-box', color: '#191D18', fontFamily: '"PingFangSC-Regular", "PingFang SC", system-ui, sans-serif', fontSize: '13px', lineHeight: '175%' }}>
                首页是归来，不是迎宾（DESIGN §1）：首页给老师自己的工作，不给海獭打招呼。
              </div>
            </div>
            <div style={{ boxSizing: 'border-box', display: 'flex', flexDirection: 'column', gap: '2px', paddingTop: '10px' }}>
              <div style={{ boxSizing: 'border-box', color: '#60665C', fontFamily: '"PingFangSC-Semibold", "PingFang SC", system-ui, sans-serif', fontSize: '12px', fontWeight: 600, lineHeight: '18px' }}>
                筛选空态
              </div>
              <div style={{ boxSizing: 'border-box', color: '#191D18', fontFamily: '"PingFangSC-Regular", "PingFang SC", system-ui, sans-serif', fontSize: '13px', lineHeight: '175%' }}>
                放过 150px 的獭獭，卡片撑高约一倍，比要做的事还抢眼，所以只写一句话。
              </div>
            </div>
          </div>
          <div style={{ boxSizing: 'border-box', display: 'flex', flexBasis: '0px', flexDirection: 'column', flexGrow: '1' }}>
            <div style={{ alignItems: 'center', borderBottomColor: '#191D18', borderBottomStyle: 'solid', borderBottomWidth: '1px', boxSizing: 'border-box', display: 'flex', gap: '10px', paddingBottom: '8px' }}>
              <div style={{ boxSizing: 'border-box', color: '#191D18', fontFamily: '"PingFangSC-Semibold", "PingFang SC", system-ui, sans-serif', fontSize: '13px', fontWeight: 600, letterSpacing: '0.08em', lineHeight: '16px' }}>
                截图之外
              </div>
            </div>
            <div style={{ borderBottomColor: '#E3E8DF', borderBottomStyle: 'solid', borderBottomWidth: '1px', boxSizing: 'border-box', display: 'flex', flexDirection: 'column', gap: '2px', paddingBlock: '10px' }}>
              <div style={{ boxSizing: 'border-box', color: '#60665C', fontFamily: '"PingFangSC-Semibold", "PingFang SC", system-ui, sans-serif', fontSize: '12px', fontWeight: 600, lineHeight: '18px' }}>
                不放獭獭的地方 · 第 133 条
              </div>
              <div style={{ boxSizing: 'border-box', color: '#191D18', fontFamily: '"PingFangSC-Regular", "PingFang SC", system-ui, sans-serif', fontSize: '13px', lineHeight: '175%' }}>
                做题、读卷、编辑；页面里一小块空着；导出完成、结果卡、一行字的等待。旧的对照图在 evidence/states-2026-11-14/。
              </div>
            </div>
            <div style={{ boxSizing: 'border-box', display: 'flex', flexDirection: 'column', gap: '2px', paddingTop: '10px' }}>
              <div style={{ boxSizing: 'border-box', color: '#60665C', fontFamily: '"PingFangSC-Semibold", "PingFang SC", system-ui, sans-serif', fontSize: '12px', fontWeight: 600, lineHeight: '18px' }}>
                动效
              </div>
              <div style={{ boxSizing: 'border-box', color: '#191D18', fontFamily: '"PingFangSC-Regular", "PingFang SC", system-ui, sans-serif', fontSize: '13px', lineHeight: '175%' }}>
                空白页和没找到的獭獭只演一次就停；看书等待、打开网站一直动，见 14 页。
              </div>
            </div>
          </div>
        </div>
      </div>
      <div style={{ alignItems: 'center', borderTopColor: '#E3E8DF', borderTopStyle: 'solid', borderTopWidth: '1px', boxSizing: 'border-box', display: 'flex', flexShrink: '0', justifyContent: 'space-between', paddingTop: '16px' }}>
        <div style={{ boxSizing: 'border-box', color: '#60665C', fontFamily: '"PingFangSC-Regular", "PingFang SC", system-ui, sans-serif', fontSize: '12px', lineHeight: '16px' }}>
          出处：BRAND.md §4.4–§4.8、§1.6 · 第 31、50、67、118、121、130、131、133 条 · 截图 evidence/login-2026-11-17-green.png、states-2026-12-22/
        </div>
        <div style={{ boxSizing: 'border-box', color: '#191D18', fontFamily: '"Inter", system-ui, sans-serif', fontSize: '13px', fontWeight: 500, lineHeight: '16px' }}>
          19
        </div>
      </div>
    </div>
  )
