// 用法：node build.mjs <输出目录>。输出 project/（画布源文件）和 prev-*.html（本机预览）。一般用 run.sh。
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
const HERE=fileURLToPath(new URL('.',import.meta.url)), S=process.argv[2], P=S+'/project'
fs.mkdirSync(P,{recursive:true})
const SANS="'Inter', 'PingFang SC', 'Noto Sans SC', 'Microsoft YaHei', sans-serif", SERIF="'Times New Roman', 'Tinos', serif"
const page=(title,root)=>`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>${title}</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=Noto+Sans+SC:wght@400;500;600&family=Tinos:wght@400;700&display=swap">
<style>
body{margin:0}
a{color:#29424D}a:hover{color:#1B2B33}
</style>
</helmet>
${root}
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{"$preview":{"width":1600,"height":900}}'>
class Component extends DCLogic {
renderVals() { return {}; }
}
</script>
</body>
</html>
`
const LOCAL={mark:'mark.png',wm:'wordmark.png',stone:'nstone.png',ghost:'gstone.png',paw:'paw.png',dive:'otter-dive.png',done:'otter-done.png',qr:'qr.png'}
const IMG=Object.fromEntries(Object.keys(LOCAL).map(k=>[k,'@@'+k+'@@']))
const root=(inner,bg='#E6EDF0')=>`<div style="position: relative; width: 1600px; height: 900px; box-sizing: border-box; overflow: hidden; background: ${bg}; color: #1B2B33; font-family: ${SANS}">\n${inner}\n</div>`
const out={}
const asks=[[24,'What does the underlined word “it” in the first paragraph refer to?'],[25,'Why did the author use the telephone box in 2006?'],[26,'What do we know about the “mini community library”?'],[27,'Why did the author start to use the “library”?']]
const img=(k,x,y,w,h,extra='')=>`<img src="${IMG[k]}" alt="" style="position: absolute; left: ${x}px; top: ${y}px; width: ${w}px; height: ${h}px${extra}">`
// 石头装号码，爪子按上去就是对的
const stone=(t,w=72,fs=30,ghost=false)=>{const h=Math.round(w*78/102);return `<span style="position: relative; flex: none; display: block; width: ${w}px; height: ${h}px"><img src="${ghost?IMG.ghost:IMG.stone}" alt="" style="position: absolute; left: 0; top: 0; width: ${w}px; height: ${h}px"><span style="position: absolute; left: 0; top: 0; width: ${w}px; line-height: ${h}px; text-align: center; font-size: ${fs}px; font-weight: 600; color: ${ghost?'#29424D':'#FFFFFF'}">${t}</span></span>`}
const paw=(t,w=100,fs=32)=>{const h=Math.round(w*317/370);return `<span style="position: relative; flex: none; display: block; width: ${w}px; height: ${h}px"><img src="${IMG.paw}" alt="答案" style="position: absolute; left: 0; top: 0; width: ${w}px; height: ${h}px"><span style="position: absolute; left: ${Math.round(w*.165)}px; top: ${Math.round(h*.535)}px; width: ${Math.round(w*.64)}px; line-height: ${Math.round(h*.46)}px; text-align: center; font-size: ${fs}px; font-weight: 600; color: #FFFFFF">${t}</span></span>`}
const lockup=(right,top,h=44)=>`<div style="position: absolute; right: ${right}px; top: ${top}px; display: flex; align-items: center; gap: ${Math.round(h*.22)}px"><img src="${IMG.mark}" alt="" style="display: block; width: ${Math.round(h*4/3)}px; height: ${h}px"><img src="${IMG.wm}" alt="獭石" style="display: block; width: ${Math.round(h*1.55*.98)}px; height: ${Math.round(h*.98)}px"></div>`
const PAPER='background: #FFFFFF; border-radius: 24px'
const paper=(x,y,w,h,extra='')=>`position: absolute; left: ${x}px; top: ${y}px; width: ${w}px; height: ${h}px; box-sizing: border-box; ${PAPER}${extra}`
const deep=(x,y,w,h)=>`position: absolute; left: ${x}px; top: ${y}px; width: ${w}px; height: ${h}px; box-sizing: border-box; border-radius: 24px; background: #2C6E56`
const NAME='2024 年 1 月浙江卷', META=NAME+' · 阅读理解 B 篇'
const paras=[['设问开篇，引入话题并交代2006年经历的背景',24],['叙述2006年用电话亭打紧急电话求助的具体事件',25],['转折过渡，引出电话亭如今变身社区图书馆的现状',26],['记叙作者对图书馆态度的转变及其原因——免费好书',27],['首尾呼应，以幽默口吻收束全文',null]]
const overview='本文是一篇带有个人回忆色彩的记叙兼议论文。作者以“你上次用电话亭打电话是什么时候”发问，回忆2006年被锁在门外靠街对面电话亭求助配钥匙的经历，再讲述如今家附近的电话亭被改造成“迷你社区图书馆”，自己从抗拒到爱上免费淘书的转变。'
const P1='When was the last time you used a telephone box? I mean to make an actual phone call – not to shelter from the rain. Ages ago, right? The last time I used a phone box for its intended purpose was…2006. I was conducting auditions (试演) for my play in my tiny old shared house in London. Hoping to impress some talented actors to come and work for me for nothing, I spread some throws over the sofas and lit candles to make it seem a bit more ”young professional”.'
const P2='As I rushed outdoors to empty the wastepaper baskets, the door swung shut behind me. Suddenly I was locked outside. My mobile phone was inside, but luckily there was a telephone box across the street. So, I called Directory Assistance, got put through to our landlady’s managing agent, and had a spare key sent to me with just enough time to get back in before the actors arrived.'
const MIX="'Times New Roman', 'Tinos', 'PingFang SC', 'Noto Sans SC', serif"
const pr=[['24','B','The shared house','in my tiny old shared house in London','第 1 段'],['25','A','To place an urgent call','I called Directory Assistance, got put through to our landlady’s managing agent, and had a spare key sent to me','第 2 段'],['26','B','Anyone can contribute to its collection','replace it with another title from their own collection','第 3 段'],['27','C','He found there were excellent free books','And these books were free. This unbeatable price-point encouraged me to experiment with dozens of titles','第 4 段']]
const gr=[[56,'However, if you’re shopping for one, buying extra','(benefit) from price reductions doesn’t make sense.','to benefit','非谓语动词'],[57,'Either your shopping is then too heavy to carry home','you can’t use what you’ve bought while it’s still fresh.','or','并列连词'],[58,'Of course, shops are not charities – they price goods in the way','will make them the most money.','that / which','定语从句'],[59,'If most of their customers are happy to buy larger quantities, that’s','they’ll promote.','what','名词性从句']]

// 一页的格子：标签一列、正文一列；水面以下讲解
const G={lab:72,txt:176,end:1520,mid:804,midTxt:904,top:80,water:704}
const INK='#1B2B33',SOFT='#4A5C66',MINT='#2C6E56',PALE='#DDF1E8',KEY='#BFE3D3',SLATE='#29424D',GREY='#E6EDF0',GKEY='#C3D3D9'
const at=(x,y,w,style,inner)=>`<div style="position: absolute; left: ${x}px; top: ${y}px; width: ${w}px; ${style}">${inner}</div>`
// 页头：左上角侧脸标志朝右看着标题，右边小石头是进度，最右是獭石字标
const pebbles=(list,cur)=>`<div style="position: absolute; right: 176px; top: 22px; display: flex; gap: 8px">${list.map(n=>stone(n,56,26.7,!cur.includes(n))).join('')}</div>`
const head=(t,meta=META,prog=null,otter=true)=>`<div style="position: absolute; left: 176px; top: 14px; height: 56px; display: flex; align-items: baseline; gap: 20px; white-space: nowrap"><h1 style="margin: 0; font-size: 36.7px; line-height: 56px; font-weight: 600">${t}</h1><p style="margin: 0; font-size: 26.7px; line-height: 56px; color: ${SOFT}">${meta}</p></div>
${prog?pebbles(...prog):''}
<img src="${IMG.mark}" alt="" style="position: absolute; left: 68px; top: 14px; width: 88px; height: 66px">
<img src="${IMG.wm}" alt="獭石" style="position: absolute; left: 1458px; top: 24px; width: 65px; height: 42px">`
const CALM=PALE,CALMW='#D3DEE3'
const water=(c=MINT,y=G.water)=>`<div style="position: absolute; left: 0; top: ${y}px; width: 1600px; height: ${900-y}px; background: ${c}"></div>`
const sheet=(h=780,extra='')=>`<div style="${paper(40,80,1520,h,extra)}"></div>`

// 1 封面
out['Main.dc.html']=page('封面',root(`${water()}
<svg aria-hidden="true" width="420" height="50" viewBox="0 0 420 50" style="position: absolute; left: 1112px; top: 730px"><path d="M10 14Q100 30 190 18M250 34Q330 44 400 32" fill="none" stroke="#72BFA4" stroke-width="6" stroke-linecap="round"></path></svg>
${img('dive',1030,150,560,555)}
<p style="position: absolute; left: 72px; top: 56px; margin: 0; font-size: 33.3px; line-height: 44px; color: ${SOFT}">${NAME}</p>
<h1 style="position: absolute; left: 66px; top: 104px; margin: 0; font-size: 116.7px; line-height: 140px; font-weight: 600; letter-spacing: -0.01em; white-space: nowrap">阅读理解 B 篇</h1>
<p style="position: absolute; left: 72px; top: 262px; margin: 0; font-size: 36.7px; line-height: 48px; white-space: nowrap">先读这几道题，再看文章</p>
<div style="${paper(40,348,980,496,'; padding: 8px 32px 8px 32px; display: flex; flex-direction: column')}">
${asks.map(([n,t])=>`<div style="flex: ${t.length>58?'1.4':'1'} 1 0; display: flex; align-items: center; gap: 32px">${stone(n,72,31)}<span style="font-family: ${SERIF}; font-size: 36.7px; line-height: 45px; text-wrap: pretty">${t}</span></div>`).join('\n')}
</div>
<img src="${IMG.wm}" alt="獭石" style="position: absolute; right: 72px; top: 56px; width: 93px; height: 60px">`))

// 2 文章地图
const RY=i=>100+i*116, off=[0,30,8,38,4]
const map=(file,title,step)=>{const last=step>5
  out[file]=page(title,root(`${head('先看文章怎么走')}
${sheet()}
${last?'':`<div style="position: absolute; left: 40px; top: ${RY(step-1)+3}px; width: 1520px; height: 110px; background: ${PALE}"></div>`}
<svg aria-hidden="true" width="200" height="640" viewBox="0 0 200 640" style="position: absolute; left: 40px; top: 80px"><path d="M${off.map((o,i)=>`${o+76} ${RY(i)-80+58}`).join('L')}" fill="none" stroke="#A3D6C2" stroke-width="5" stroke-linecap="round" stroke-dasharray="1 15"></path></svg>
${paras.map(([t,q],i)=>{const seen=i<step,y=RY(i)
  return `<div style="position: absolute; left: ${72+off[i]}px; top: ${y+27}px">${stone(i+1,80,37,!seen)}</div>
${seen?at(224,y,1296,'height: 116px; display: flex; align-items: center; gap: 20px',`<span style="flex: 1 1 0; font-size: 40px; line-height: 52px; white-space: nowrap; font-weight: ${i===step-1&&!last?'600':'400'}">${t}</span><span style="flex: none; width: 110px; font-size: 30px; white-space: nowrap; color: ${MINT}; font-weight: 600">${q?'第 '+q+' 题':''}</span>`):''}`}).join('\n')}
${last?`${water(CALM)}${at(G.txt+48,G.water+22,1296,'',`<p style="margin: 0; font-size: 30px; line-height: 44px; text-wrap: pretty">${overview}</p>`)}${at(G.lab,G.water+22,140,`color: ${MINT}`,`<p style="margin: 0; font-size: 36.7px; line-height: 46px; font-weight: 600">全文<br>大意</p>`)}`:''}`))}
map('Map2.dc.html','文章地图：点到第 3 段',3)
map('Map3.dc.html','文章地图：最后出大意',6)

// 3 带读
out['Passage.dc.html']=page('带读全文',root(`${head('带读全文')}
${sheet()}
${[P1,P2].map((t,i)=>at(G.lab,[112,508][i],72,'',stone(i+1,80,37))+at(G.txt,[106,502][i],1344,'',`<p style="margin: 0; font-family: ${MIX}; font-size: 40px; line-height: 58px">${t}</p>`)).join('\n')}`))

// 4、5 讲题
const TXT="'Times New Roman', 'Tinos', 'PingFang SC', 'Noto Sans SC', 'Microsoft YaHei', serif"
const hl=(t,c)=>`<span style="background: ${c}; border-radius: 6px; padding: 3px 0; -webkit-box-decoration-break: clone; box-decoration-break: clone">${t}</span>`
const QN=['24','25','26','27']
function q({file,title,no,skill,para,text,ly,sy,stem,zh,opts,ans,shown,row,rowTone,arrow,board,fs=40,lh=54}){
  const o=[sheet()]
  const X=i=>i%2?G.mid:G.lab, Y=i=>sy+116+(i>1?92:0)
  if(shown) opts.forEach((_,i)=>{const good='ABCD'[i]===ans, talk='ABCD'[i]===row; if(good||talk) o.push(`<div style="position: absolute; left: ${X(i)-16}px; top: ${Y(i)-6}px; width: ${i%2?756:724}px; height: 88px; border-radius: 16px; background: ${good?PALE:GREY}"></div>`)})
  if(arrow) o.push(`<svg aria-hidden="true" width="1600" height="900" viewBox="0 0 1600 900" style="position: absolute; left: 0; top: 0; pointer-events: none"><path d="${arrow.d}" fill="none" stroke="${arrow.c}" stroke-width="5" stroke-linecap="round"${arrow.dash?' stroke-dasharray="14 12"':''}></path><path d="${arrow.tip}" fill="none" stroke="${arrow.c}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"></path></svg>`)
  o.push(at(G.lab,ly,104,`font-size: 30px; line-height: ${lh}px; white-space: nowrap; word-spacing: -5px; color: ${SOFT}`,`第 ${para} 段`))
  o.push(at(G.txt,ly,1344,`font-family: ${TXT}; font-size: ${fs}px; line-height: ${lh}px`,text))
  o.push(`<div style="position: absolute; left: ${G.txt}px; top: ${sy-22}px; width: 1344px; height: 2px; background: ${GREY}"></div>`)
  o.push(at(G.lab,sy+4,72,'',stone(no,72,31)),at(G.txt,sy,1344,`font-family: ${TXT}`,`<p style="margin: 0; font-size: 36.7px; line-height: 48px; font-weight: 700">${stem}</p><p style="margin: 0; font-size: 30px; line-height: 40px; color: ${SOFT}">${zh}</p>`))
  opts.forEach(([en,cn,tag],i)=>{const L='ABCD'[i],good=shown&&L===ans,x=X(i),y=Y(i)
    o.push(at(x-(good?14:0),y-(good?6:-9),good?100:72,'',good?paw(L,100,34):stone(L,72,33)))
    o.push(at(i%2?G.midTxt:G.txt,y-2,i%2?616:592,`font-family: ${TXT}`,`<p style="margin: 0; font-size: 35px; line-height: 42px; white-space: nowrap">${en}</p><p style="margin: 0; display: flex; justify-content: space-between; font-size: 30px; line-height: 40px; color: ${SOFT}"><span>${cn}</span>${shown?`<span style="font-family: ${SANS}; font-weight: 600; color: ${good?MINT:SLATE}">${tag}</span>`:''}</p>`))})
  if(board) o.push(water(board.c),at(G.lab,G.water+26,72,'',stone(board.l,72,33)),at(G.txt,G.water+20,1344,'',`<p style="margin: 0; font-size: 36.7px; line-height: 52px; font-weight: 600; white-space: nowrap; color: ${board.c===CALM?MINT:SLATE}">${board.t}</p><p style="margin: 8px 0 0; font-size: 30px; line-height: 44px">${board.b}</p>`))
  out[file]=page(title,root(`${head(skill,META,[QN,[no]])}\n${o.join('\n')}`))
}
const E25=['','Suddenly I was locked outside. My mobile phone was inside, but luckily there was a telephone box across the street. So, ','I called Directory Assistance',', got put through to our landlady’s managing agent, and had a spare key sent to me',' with just enough time to get back in before the actors arrived.']
const O25=[['To place an urgent call.','为了打一个紧急电话。','同义替换'],['To put up a notice.','为了张贴一则通知。','无中生有'],['To shelter from the rain.','为了躲雨。','原词照搬'],['To hold an audition.','为了举行一场试演。','对象错配']]
const S25={no:'25',skill:'细节理解',para:2,ly:100,sy:388,stem:'Why did the author use the telephone box in 2006?',zh:'作者在2006年为什么使用那个电话亭？',ans:'A'}
q({...S25,file:'Q25a.dc.html',title:'讲题：先做',text:'… '+E25.join(''),opts:O25})
q({...S25,file:'Q25.dc.html',title:'讲题：讲答案',shown:true,row:'A',text:'… '+hl(E25[1]+hl(E25[2],KEY)+E25[3],PALE)+E25[4],opts:[[hl('To place an urgent call',KEY)+'.',O25[0][1],O25[0][2]],...O25.slice(1)],
 arrow:{c:MINT,d:'M62 500C36 420 48 262 160 236',tip:'M143 226L161 235L149 251'},
 board:{c:CALM,l:'A',t:'To place an urgent call ＝ I called Directory Assistance',b:'选项 place an urgent call（打紧急电话）是对原文 called Directory Assistance 求助配钥匙这一情节的同义概括，因作者被反锁、手机在屋内、需赶在演员到来前拿到钥匙，故属紧急来电。'}})
q({file:'Q26.dc.html',title:'讲题：讲错项',no:'26',skill:'细节理解',para:3,ly:104,sy:388,fs:43.3,lh:60,shown:true,ans:'B',row:'A',
 text:`… The last one standing has just been ${hl('turn into a “mini community library”',GKEY)}: any passer-by can “borrow” a book from its shelves return it later, or replace it with another title from their own collection.`,
 stem:'What do we know about the “mini community library”?',zh:'关于“迷你社区图书馆”，我们可以了解到什么？',
 opts:[[`It ${hl('provides phone service',GKEY)} for free.`,'它免费提供电话服务。','黑白颠倒'],['Anyone can contribute to its collection.','任何人都可以为它的藏书添砖加瓦。','同义替换'],['It is popular among young readers.','它在年轻读者中很受欢迎。','无中生有'],['Books must be returned within a month.','书必须在一个月内归还。','无中生有']],
 arrow:{c:SLATE,dash:1,d:'M60 510C38 430 40 262 76 172',tip:'M60 182L78 168L84 190'},
 board:{c:CALMW,l:'A',t:'provides phone service ≠ turn into a “mini community library”',b:'原文明确电话亭已被改造成图书馆，电话功能已不复存在（第五段也说它已无法帮作者联系钥匙），选项却称其提供电话服务，与原文相反。'}})

// 6 同义替换
const H=[150,206,150,206]; let yy=130
out['Swap.dc.html']=page('同义替换',root(`${head('选项换了什么说法',META,[QN,QN])}
${sheet()}
${at(G.txt+104,96,400,`font-size: 30px; line-height: 40px; color: ${SOFT}`,'选项')}${at(804,96,400,`font-size: 30px; line-height: 40px; color: ${SOFT}`,'原文')}
${pr.map(([n,l,a,b,w],i)=>{const y=yy+(i?0:8),h=H[i];yy=y+h;const c=y+h/2;return `${i?`<div style="position: absolute; left: ${G.txt}px; top: ${y}px; width: 1344px; height: 2px; background: ${GREY}"></div>`:''}
${at(G.lab,c-28,72,'',stone(n,72,31))}${at(G.txt-6,c-42,100,'',paw(l,98,34))}
${at(280,y,440,`height: ${h}px; display: flex; align-items: center; font-family: ${SERIF}; font-size: 40px; line-height: 50px`,`<span style="text-wrap: pretty">${a}</span>`)}
${at(728,y,56,`height: ${h}px; display: flex; align-items: center; font-size: 40px; font-weight: 600; color: ${MINT}`,'＝')}
${at(804,y,600,`height: ${h}px; display: flex; align-items: center; font-family: ${SERIF}; font-size: 38.3px; line-height: 50px`,`<span style="text-wrap: pretty">${b}</span>`)}
${at(1420,y,100,`height: ${h}px; display: flex; align-items: center; justify-content: flex-end; font-size: 30px; color: ${SOFT}; white-space: nowrap`,w)}`}).join('\n')}`))

// 7 语法填空
const GN=['56','57','58','59','60','61','62','63','64','65']
out['Fill.dc.html']=page('语法填空',root(`${head('逐句填空',NAME+' · 语法填空').replace('</p></div>','</p></div>'+`<div style="position: absolute; right: 176px; top: 24px; display: flex; gap: 4px">${GN.map(n=>stone(n,54,26.7,!['56','57','58','59'].includes(n))).join('')}</div>`)}
${sheet()}
${gr.map(([n,a,b,k,t],i)=>{const y=96+i*187,done=i<3;return `${i===2?`<div style="position: absolute; left: 40px; top: ${y}px; width: 1520px; height: 187px; background: ${PALE}"></div>`:''}${i&&i<2?`<div style="position: absolute; left: ${G.txt}px; top: ${y}px; width: 1344px; height: 2px; background: ${GREY}"></div>`:''}
${at(done?G.lab-14:G.lab,y+(done?50:64),100,'',done?paw(n,100,31):stone(n,72,31))}
${at(G.txt,y,1040,`height: 187px; display: flex; align-items: center; font-family: ${SERIF}; font-size: 40px; line-height: 56px`,`<p style="margin: 0; text-wrap: pretty">${a} ${done?`<span style="padding: 0 6px; color: ${MINT}; font-weight: 700; border-bottom: 3px solid ${MINT}">${k}</span>`:`<span style="display: inline-block; width: 130px; border-bottom: 3px solid ${INK}"></span>`} ${b}</p>`)}
${done?at(1260,y,260,`height: 187px; display: flex; align-items: center; justify-content: flex-end; font-size: 33.3px; font-weight: 600; color: ${MINT}`,t):''}`}).join('\n')}`))

// 8 收尾
out['End.dc.html']=page('收尾',root(`${water()}
<svg aria-hidden="true" width="700" height="60" viewBox="0 0 700 60" style="position: absolute; left: 880px; top: 722px"><path d="M40 12Q150 26 260 18M460 10Q560 22 650 12" fill="none" stroke="#72BFA4" stroke-width="6" stroke-linecap="round"></path></svg>
${img('done',900,356,600,350)}
<p style="position: absolute; left: 72px; top: 56px; margin: 0; font-size: 33.3px; line-height: 44px; color: ${SOFT}">${META}</p>
<h1 style="position: absolute; left: 66px; top: 104px; margin: 0; font-size: 116.7px; line-height: 140px; font-weight: 600; white-space: nowrap">扫码接着看</h1>
<div style="${paper(40,332,512,512,'; padding: 40px')}"><img src="${IMG.qr}" alt="回到题库的二维码" style="display: block; width: 432px; height: 432px"></div>
<p style="position: absolute; left: 600px; top: 740px; margin: 0; font-size: 36.7px; line-height: 52px; color: #FFFFFF; white-space: nowrap">本篇讲评<br>词汇和话题相近的真题</p>
<img src="${IMG.wm}" alt="獭石" style="position: absolute; right: 72px; top: 56px; width: 93px; height: 60px">`))

// —— 规范 ——
const h2=t=>`<h2 style="margin: 0; font-size: 36.7px; line-height: 48px; font-weight: 600">${t}</h2>`
const small=`font-size: 30px; line-height: 42px; color: ${SOFT}`
const sw=(c,name,job,t='#FFFFFF')=>`<div style="display: flex; align-items: center; gap: 28px"><div style="flex: none; width: 170px; height: 88px; box-sizing: border-box; border-radius: 16px; background: ${c}; ${c==='#FFFFFF'?'border: 2px solid #C3D3D9; ':''}color: ${t}; display: flex; align-items: center; justify-content: center; font-size: 26.7px">${c}</div><div><p style="margin: 0; font-size: 33.3px; line-height: 44px; font-weight: 600">${name}</p><p style="margin: 0; ${small}">${job}</p></div></div>`
const ty=(pt,use,st)=>`<div style="display: grid; grid-template-columns: 116px minmax(0, 1fr); align-items: baseline"><span style="font-size: 30px; color: ${SOFT}">${pt} 磅</span><span style="font-size: ${(pt/.6).toFixed(1)}px; line-height: 1.3; white-space: nowrap; ${st}">${use}</span></div>`
const two=(t,l,r)=>root(`${head('规范',t)}
<div style="${paper(40,80,748,780,'; padding: 32px 36px; display: flex; flex-direction: column; justify-content: space-between')}">${l}</div>
<div style="${paper(812,80,748,780,'; padding: 32px 36px; display: flex; flex-direction: column; justify-content: space-between')}">${r}</div>`)
out['Spec1.dc.html']=page('规范：颜色和字',two('颜色和字',`${h2('一种颜色只管一件事')}
${sw('#E6EDF0','底色','每一页都是它，不放花纹',INK)}
${sw('#FFFFFF','白纸','卷子上的字',INK)}
${sw('#2C6E56','深薄荷','答案、爪子；封面和收尾的水面')}
${sw('#DDF1E8','浅薄荷','依据、答案那一格、讲答案的底',INK)}
${sw('#29424D','石板墨','错项；讲它时底用浅一档 #D3DEE3')}
${sw('#6E828C','石色','石头，里面装号码')}`,`${h2('六档字号')}
${ty(70,'封面标题','font-weight: 600')}
${ty(24,'原文 Read the passage','font-family: '+MIX)}
${ty(22,'题干 Why did the author','font-family: '+MIX+'; font-weight: 700')}
${ty(21,'选项 To place an urgent call.','font-family: '+MIX)}
${ty(18,'讲解、译文、段号、错因','')}
${ty(16,'页头里的卷名','color: '+SOFT)}
<p style="margin: 0; ${small}">学生要读的字不小于 18 磅。讲解的第一行放到 22 磅，用粗体。原文短就放大到 26 磅。</p>`))
const rule=(pic,name,job)=>`<div style="display: grid; grid-template-columns: 150px minmax(0, 1fr); gap: 24px; align-items: center"><div style="display: flex; justify-content: center">${pic}</div><div><p style="margin: 0; font-size: 33.3px; line-height: 44px; font-weight: 600">${name}</p><p style="margin: 0; ${small}">${job}</p></div></div>`
const arr=(c,d)=>`<svg aria-hidden="true" width="130" height="40" viewBox="0 0 130 40" style="display: block"><path d="M6 32C40 8 80 6 120 18" fill="none" stroke="${c}" stroke-width="5" stroke-linecap="round"${d?' stroke-dasharray="14 12"':''}></path><path d="M106 6L121 18L104 27" fill="none" stroke="${c}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"></path></svg>`
out['Spec2.dc.html']=page('规范：记号',two('记号',`${h2('四样东西认出獭石')}
${rule(stone('25',100,43),'石头装号码','题号、段号、A B C D；页头那排小石头是进度')}
${rule(paw('A',118,40),'爪子只盖对的','答案出来才按上去')}
${rule(`<img src="${IMG.mark}" alt="" style="display: block; width: 120px; height: 90px">`,'侧脸从纸边探头','就是正式标志，在左上角，朝着标题看')}
${rule(`<div style="width: 140px; height: 90px; border-radius: 12px; overflow: hidden; background: #E6EDF0; position: relative"><div style="position: absolute; left: 0; right: 0; bottom: 0; height: 40px; background: ${PALE}"></div></div>`,'讲解从下面上来','点一下才出现，讲完退下去，白纸空出来写字')}`,`${h2('讲到哪，亮到哪')}
${rule(`<span style="font-family: ${SERIF}; font-size: 36.7px">${hl('a book',PALE)}</span>`,'依据铺浅底','原文里能定答案的那一句')}
${rule(`<span style="font-family: ${SERIF}; font-size: 36.7px">${hl('a book',KEY)}</span>`,'对上的词深一档','选项和原文用同一种底')}
${rule(arr(MINT),'实线是答案','从选项指回原文')}
${rule(arr(SLATE,1),'虚线是错项','讲哪个错项，只亮哪个')}
<p style="margin: 0; ${small}">对错不只靠颜色：对的有爪子，错的写着错因。</p>`))
const k=.44, r2=(x,y,w,h,bg,t='',c=INK,ex='')=>`<div style="position: absolute; left: ${(x*k).toFixed(1)}px; top: ${(y*k).toFixed(1)}px; width: ${(w*k).toFixed(1)}px; height: ${(h*k).toFixed(1)}px; box-sizing: border-box; background: ${bg}; color: ${c}; display: flex; align-items: center; justify-content: center; font-size: 26.7px; white-space: nowrap; ${ex}">${t}</div>`
const mini=wet=>`<div style="position: relative; width: 704px; height: 396px; overflow: hidden; background: #E6EDF0">${r2(40,80,1520,780,'#FFFFFF','',INK,'border-radius: 10px')}
${r2(60,16,112,48,'transparent','獭獭')}${r2(190,16,500,48,'transparent','在讲什么',INK,'justify-content: flex-start')}${r2(1130,16,200,48,'transparent','进度')}${r2(1390,16,140,48,'transparent','獭石')}
${r2(72,104,88,240,GREY)}${r2(176,104,1344,240,GREY,'原文')}${r2(72,384,88,88,GREY)}${r2(176,384,1344,88,GREY,'题干')}
${[0,1].map(i=>r2(72,500+i*92,88,80,GREY)+r2(176,500+i*92,600,80,GREY,'选项')+r2(824,500+i*92,88,80,GREY)+r2(928,500+i*92,592,80,GREY,'选项')).join('')}
${wet?r2(0,704,1600,196,PALE,'讲解',MINT):r2(72,720,1448,120,'transparent','空着，老师写字',SOFT)}</div>`
out['Spec3.dc.html']=page('规范：版面',root(`${head('规范','版面')}
${sheet()}
${at(72,108,704,'',h2('先做：下面空着'))}${at(824,108,704,'',h2('讲解：从下面上来'))}
${at(72,176,704,'border: 2px solid #C3D3D9; box-sizing: content-box; margin: -2px',mini(false))}${at(824,176,704,'border: 2px solid #C3D3D9; box-sizing: content-box; margin: -2px',mini(true))}
${at(72,616,704,'font-size: 33.3px; line-height: 50px',`<p style="margin: 0 0 16px">左边一列放号码，右边放字，每页都对齐。</p><p style="margin: 0">四周留 40。纸里的字离纸边 32 到 40。</p>`)}
${at(824,616,704,'font-size: 33.3px; line-height: 50px',`<p style="margin: 0 0 16px">讲解先用一行粗体说结论，再用两行说为什么。</p><p style="margin: 0">点击顺序：依据，答案，A 到 D 逐个讲。</p>`)}`))

const X=[0,1680,3360,5040],R=[0,1320,2640,3960]
const boards={}, put=(f,c,r,t)=>boards[f]={x:X[c],y:R[r],w:1600,h:900,title:t}
put('Spec1.dc.html',0,0,'规范：颜色和字');put('Spec2.dc.html',1,0,'规范：记号');put('Spec3.dc.html',2,0,'规范：版面')
put('Main.dc.html',0,1,'1 封面');put('Map2.dc.html',1,1,'2 文章地图：点到第 3 段');put('Map3.dc.html',2,1,'2 文章地图：最后出大意')
put('Passage.dc.html',0,2,'3 带读全文');put('Q25a.dc.html',1,2,'4 讲题：先做');put('Q25.dc.html',2,2,'4 讲题：讲答案');put('Q26.dc.html',3,2,'5 讲题：讲错项')
put('Swap.dc.html',0,3,'6 同义替换');put('Fill.dc.html',1,3,'7 语法填空');put('End.dc.html',2,3,'8 收尾')
const note=(r,t)=>({x:0,y:R[r]-260,text:t,kind:'title1',maxW:4960})
const SP=process.argv[2]
const ids=JSON.parse(fs.readFileSync(HERE+'blobs.json','utf8')) // 画布里已上传图片的编号；换了图要重新上传并改这里
for(const f in out){
  fs.writeFileSync(P+'/'+f,out[f].replace(/@@(\w+)@@/g,(_,k)=>ids[k]?'/_blob/'+ids[k]:'MISSING-'+k))
  fs.writeFileSync(SP+'/prev-'+f.replace('.dc',''),out[f].replace(/@@(\w+)@@/g,(_,k)=>'file://'+HERE+'assets/'+LOCAL[k]).replace(/<link rel="stylesheet"[^>]*>/,'').replaceAll("'Noto Sans SC'","'Noto Sans CJK SC'"))}
fs.writeFileSync(P+'/canvas.json',JSON.stringify({v:3,createdOnFiles:{v:1,at:'2026-12-28T16:33:49Z'},title:'獭石课件模板',launch:{view:'canvas'},pages:[],boards,order:Object.keys(boards),notes:{r1:note(0,'规范'),r2:note(1,'照规范做出来的一套')},designSystems:[]},null,1))
