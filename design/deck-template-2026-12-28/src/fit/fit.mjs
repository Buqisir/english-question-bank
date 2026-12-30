import { readFileSync, existsSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import path from 'node:path'
// 在带 438ccf39a（claude/project-thread-qxes5p）的检出里跑，出 fit.json 到当前目录，再跑 fit.py
const root=execSync('git rev-parse --show-toplevel').toString().trim()
const {deckSourceFromPaper}=await import(root+'/shared/deck/source.mjs')
const {generatePagesOfKind}=await import(root+'/shared/deck/generate.mjs')
const files=execSync('git ls-files | grep analyses/reading-choice-analysis-v1.json',{cwd:root}).toString().trim().split('\n'),seen=new Set(),out=[]
const plain=c=>c.replace(/<\/p>/g,'\n').replace(/<[^>]+>/g,'').replace(/&quot;/g,'"').replace(/&amp;/g,'&').trim()
for(const f of files){const dir=path.join(root,path.dirname(path.dirname(f))),p=path.join(dir,'paper-asset.json');if(!existsSync(p))continue
 const asset=JSON.parse(readFileSync(p)),readingAnalysis=JSON.parse(readFileSync(path.join(root,f)));if(seen.has(asset.paper.paperId))continue;seen.add(asset.paper.paperId)
 for(const g of Object.keys(asset.content.groups)){let s;try{s=deckSourceFromPaper({asset,groupId:g,readingAnalysis})}catch{continue}if(s?.kind!=='reading')continue
  for(const q of s.questions){let pg;try{[pg]=generatePagesOfKind({...s,questions:[q]},'question')}catch{continue}
   const e=pg.slide.elements,t=r=>e.filter(x=>x.id.startsWith('g:'+r)&&x.type==='text').map(x=>plain(x.content))
   out.push({id:asset.paper.paperId+' '+q.no,opt:t('option:'),tag:['a','b','c','d'].map(l=>t('tag-'+l)[0]||''),ex:t('explain'),src:t('excerpt:')[0]||'',stem:t('stem:')[0]||''})}}}
writeFileSync('fit.json',JSON.stringify(out));console.log(seen.size,out.length)
