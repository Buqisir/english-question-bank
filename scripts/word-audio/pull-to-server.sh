#!/bin/bash
# 单词录音放上服务器（BUB-785）。在服务器上用 root 跑（TAT，超时给 1800 秒）；从公开仓库取文件，限速 0.8 MB/s，不用任何密钥。
#   CODE=<登记所在的提交> SOURCES="<音频提交>:<音频目录> ..." bash pull-to-server.sh
# 先在临时目录里逐条核 SHA-256 和大小；登记里每一条都有了，才把新文件改名放进 word-audio。已有的文件不动、不删。
# 半个文件不能放进去：浏览器会缓存一年，备份传走后也不许覆盖。
set -euo pipefail
DATA="${DATA:-/opt/eqb/shared/data}"; OWNER="${OWNER:-eqb}"; LIMIT="${LIMIT:-800000}"
[[ "${CODE:-}" =~ ^[0-9a-f]{40}$ && -n "${SOURCES:-}" ]] || { echo "要写 CODE 和 SOURCES（提交号写全 40 位）"; exit 1; }
REPO=https://github.com/Buqisir/english-question-bank
TMP="$DATA/.word-audio-incoming"
free=$(df --output=avail -BG "$DATA" | tail -1 | tr -dc 0-9); echo "剩余 ${free}G"; (( free >= 12 )) || { echo "不到 12G，停"; exit 1; }
exec 9>"$DATA/.word-audio.lock"; flock -n 9 || { echo "另一次还在跑，停"; exit 1; }
rm -rf "$TMP"; mkdir "$TMP"; cd "$TMP"
trap 'kill $PROXY 2>/dev/null || true; rm -rf "$TMP"' EXIT
NODE=$(command -v node || ls /opt/eqb/node*/bin/node /usr/local/bin/node 2>/dev/null | head -1 || true); echo "node: $NODE"; [[ -x "$NODE" ]] || { echo "找不到 node，停"; exit 1; }
cat > proxy.mjs <<'J'
import http from 'node:http'; import net from 'node:net'; import { Transform } from 'node:stream'
const limit=+process.argv[2]; let next=0
const slow=()=>new Transform({transform(c,_,done){const now=Date.now();next=Math.max(next,now)+c.length*1000/limit;setTimeout(()=>done(null,c),next-now)}})
const s=http.createServer((q,r)=>r.writeHead(405).end())
s.on('connect',(q,c)=>{const [h,p]=q.url.split(':');if(h!=='github.com')return c.destroy();const u=net.connect(+p,h,()=>{c.write('HTTP/1.1 200 OK\r\n\r\n');c.pipe(u);u.pipe(slow()).pipe(c)});for(const x of[u,c])x.on('error',()=>{u.destroy();c.destroy()})})
s.listen(0,'127.0.0.1',()=>console.log(s.address().port))
J
"$NODE" proxy.mjs "$LIMIT" > port & PROXY=$!
for _ in 1 2 3 4 5 6 7 8 9 10; do [[ -s port ]] && break; sleep 0.5; done
if [[ -z "${NOPROXY:-}" ]]; then export https_proxy="http://127.0.0.1:$(cat port)"; fi
export GIT_TERMINAL_PROMPT=0 GIT_CONFIG_NOSYSTEM=1 HOME="$TMP"
git init -q repo; cd repo; git remote add origin "$REPO"; git config remote.origin.promisor true; git config remote.origin.partialclonefilter blob:none; git config gc.auto 0
get() { # 提交 目录
  git fetch -q --depth 1 --filter=blob:none origin "$1"
  git sparse-checkout set --no-cone "/$2"; git -c advice.detachedHead=false checkout -q "$1"; }
get "$CODE" data/vocabulary/word-audio/recordings.csv; cp data/vocabulary/word-audio/recordings.csv "$TMP/recordings.csv"
mkdir "$TMP/store"
for one in $SOURCES; do
  commit="${one%%:*}"; dir="${one#*:}"; get "$commit" "$dir/"; date +%T
  "$NODE" -e '
const fs=require("fs"),path=require("path"),h=require("crypto");const [,from,to,csv]=process.argv
const want=new Map(fs.readFileSync(csv,"utf8").split("\n").slice(1).filter(Boolean).map(l=>[l.slice(0,64),+l.split(",")[1]]))
let n=0;for(const f of fs.readdirSync(from)){if(!f.endsWith(".mp3"))continue;const b=fs.readFileSync(path.join(from,f)),s=h.createHash("sha256").update(b).digest("hex")
if(want.get(s)===b.length){fs.writeFileSync(path.join(to,s.slice(0,32)+".mp3"),b);n++}}console.log("放进",n)' "$dir" "$TMP/store" "$TMP/recordings.csv"
done
"$NODE" -e '
const fs=require("fs"),h=require("crypto");const [,fresh,live,csv]=process.argv
const rows=fs.readFileSync(csv,"utf8").split("\n").slice(1).filter(Boolean).map(l=>l.slice(0,64));let missing=0,damaged=0,bytes=0,already=0
for(const s of rows){const name=s.slice(0,32)+".mp3",old=live+"/"+name,at=fs.existsSync(old)?old:fresh+"/"+name
if(!fs.existsSync(at)){missing++;continue}
const b=fs.readFileSync(at);bytes+=b.length;if(h.createHash("sha256").update(b).digest("hex")!==s)damaged++;else if(at===old){already++;fs.rmSync(fresh+"/"+name,{force:true})}}
console.log(JSON.stringify({登记:rows.length,原来就有:already,要新增:fs.readdirSync(fresh).length,缺:missing,坏:damaged,字节:bytes}));if(missing||damaged)process.exit(1)' "$TMP/store" "$DATA/word-audio" "$TMP/recordings.csv"
cd "$DATA"; chown -R "$OWNER:$OWNER" "$TMP/store"; chmod 755 "$TMP/store"; find "$TMP/store" -name '*.mp3' -exec chmod 644 {} +; sync
if [[ -d word-audio ]]; then find "$TMP/store" -name '*.mp3' -exec mv -n -t word-audio {} +; else mv -T "$TMP/store" word-audio; fi
ls -ld word-audio; ls word-audio | wc -l; du -sh word-audio; df -h "$DATA" | tail -1
