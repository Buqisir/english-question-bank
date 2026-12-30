// 「漏登记」类检查（BUB-757）：ship-main --preflight 占用 GitHub 的整套 Verify 之前，先在本机并行跑完这些。
// 起因：2026-12-21 到 12-29 的 28 次 Verify 红灯里，15 次有这类检查没过，其中 8 次只红在这上面；
// 每次都白等一整轮（约 15 分钟），补的往往只是一行登记。
//
// 收进来的条件：扫整个仓库的登记表、清单、索引、基线或写法规则，新代码漏写一处就红；不开浏览器，不量时间，
// 单独跑一分钟左右以内。只测某个功能做得对不对的不收，那些照旧由推前小检和 GitHub 管。
// 值写的是「怎么补」：失败时跟在具体缺了哪一处后面打印。加一项前先在本机量时间，整组要保持在两三分钟内。
export const REGISTRATION_CHECKS = Object.freeze({
  // 登记表、清单、索引
  'scripts/verify-architecture-housekeeping.mjs': '新检查登记到 scripts/verify-ci.mjs（CI 里跑不了的写进 scripts/lib/manualChecks.json 并说明原因），再到 scripts/README.md 的检查表加一行，写它防什么错',
  'scripts/verify-amp-orb-deploy.mjs': '新的建表模块：表在主库（question-bank 等部署快照管的库）里，加进 scripts/lib/ampOrbDeploy.mjs 的 EQB_PERSISTENCE_AUTHORITY_PATHS；自己单独一个库，加进 scripts/verify-amp-orb-deploy.mjs 的 OWN_DATABASE_FILE_MODULES 并写明是哪个库、怎么撤回',
  'scripts/verify-server-timers.mjs': '服务端新加的 setTimeout / setInterval：用 runNamed 给它做的事起名；不需要名字的，按原因加进 scripts/verify-server-timers.mjs 的 NO_NAME',
  'scripts/verify-library-scans.mjs': '整库读取改成 runSliced 分段；确认分段后登记到 scripts/verify-library-scans.mjs 的对应名单（SCANS、YIELDERS、STARTUP 等，报错里写了是哪一张）',
  'scripts/verify-route-canonical-targets.mjs': '同步打开卷子的路由先备好目标；确认后登记到 scripts/verify-route-canonical-targets.mjs 的对应名单（报错里写了是哪一张）',
  'scripts/verify-server-routes-reachable.mjs': '两条路由的地址撞了，后登记的永远走不到：给其中一条换地址',
  'scripts/verify-release-data-paths.mjs': '仓库里的 data/ 到不了生产：服务端要读的数据放到 server/ 下；.gitignore 新开的 data/ 子目录写进 scripts/verify-release-data-paths.mjs 的 REPO_DATA_DIRS',
  'scripts/verify-cloud-env.mjs': '密钥不要直接读 process.env，用 cloudSecret()',
  // 生成的文件和基线
  'scripts/verify-off-syllabus-stable.mjs': '词条改动让样卷的超纲口径变了：逐条看过、确认该变，再跑 node scripts/verify-off-syllabus-stable.mjs --update，把 scripts/paper-dictionary/off-syllabus/baseline.json 一起提交，原因写进提交说明',
  'scripts/verify-sense-assets.mjs': '义项资产表和它的来源对不上：跑 node scripts/sense-assets/build-sense-assets.mjs、scripts/sense-assets/build-next-queue.mjs 和 scripts/word-books/build-vocabulary-visuals.mjs，把重新生成的文件一起提交',
  'scripts/verify-paper-font-advance-table.mjs': '字宽表和字体对不上：跑 node scripts/verify-paper-font-advance-table.mjs --write，把重新生成的文件一起提交',
  'scripts/verify-paper-surface-mjs-declaration-parity.mjs': '同名的 .d.ts 和 .d.mts 要一起改，内容保持一致',
  'scripts/verify-canonical-paper-group-surface-adapter-declaration-parity.mjs': '同名的 .d.ts 和 .d.mts 要一起改，内容保持一致',
  // 写法规则
  'scripts/verify-undefined-names.mjs': '用了没定义的名字，多半是漏了 import',
  'scripts/verify-h11a-http-client.mjs': '页面里不要直接用 fetch，改用 apiFetch',
  'scripts/verify-radius-family.mjs': '圆角只用 0、4、8、12、16、999px 和 50%，不要加进基线',
  'scripts/verify-ipa-font.mjs': '音标要标 lang="en-fonipa"，字体只由 shared-ui/ipa.css 定；词典里出现字体没有的符号，先看是不是写错，真要用就改 scripts/generate-ipa-font.py 重切',
  'scripts/verify-motion-tokens.mjs': '动效用角色变量 --motion-<角色>（如 --motion-state），不要手写时长，也不要直接用 --motion-fast 这类',
  'scripts/verify-page-width.mjs': '页面宽度用版心变量，不要另写宽度；确实不是版心的（纸面、弹层），写进 scripts/verify-page-width.mjs 的 BASELINE 并说明',
  'scripts/verify-unused-css.mjs': '样式没人用了就删掉；确实在用而检查认不出的，写进 scripts/verify-unused-css.mjs 的 KEEP 并说明',
  'scripts/verify-lecture-panel-css.mjs': '讲评栏用到的 class 要有样式；只当钩子用的加进 scripts/verify-lecture-panel-css.mjs 的 HOOK_ONLY',
  'scripts/verify-solid-button-hover.mjs': '页面里管所有键的悬停样式盖住了实心键：缩小选择器范围',
  'scripts/verify-error-copy-mainline.mjs': '报错文字用 describeError / errorCopy，不要直接显示原始错误',
  'scripts/verify-no-ui-emoji.mjs': '界面里不用 emoji，改用 EqbIcons 里的图标',
  'scripts/verify-paper-surface-tokens.mjs': '卷面样式的变量和 tokens.mjs 要一起改',
})
