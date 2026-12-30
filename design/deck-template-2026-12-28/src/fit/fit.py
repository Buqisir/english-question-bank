import json,re,math
from PIL import ImageFont
L='/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf'
f={}
def w(t,s):
    F=f.setdefault(s,ImageFont.truetype(L,round(s*10)))
    return sum(s if ord(c)>0x2e7f else F.getlength(c)/10 for c in t)
D=json.load(open('fit.json'));n=len(D);en=zh=both=ex3=ex=src=st=0;maxl={}
for q in D:
    a=b=False
    for i,o in enumerate(q['opt'][:4]):
        p=re.sub(r'^[A-D]\. ','',o).split('\n'); W=616 if i%2 else 592
        if w(p[0],35)>W:a=True
        t=re.sub(r'^[^\u4e00-\u9fff]*(答案 · )?','',q['tag'][i])
        if len(p)>1 and w(p[1],30)+len(t)*30+16>W:b=True
    en+=a;zh+=b;both+=a or b
    for t in q['ex']:
        p=t.split('\n');ex+=1
        k=math.ceil(w(' '.join(p[1:]),30)*1.04/1344);maxl[k]=maxl.get(k,0)+1
    k=math.ceil(w(q['src'].replace('\n',''),40)*1.03/1344); src+= k>4
print('questions',n,'opt en wraps',en,'zh+tag wraps',zh,'either',both,'| explain cards',ex,'lines',dict(sorted(maxl.items())),'| excerpt >4 lines at 24pt',src)
def k(q,s): return math.ceil(w(q['src'].replace('\n',''),s)*1.03/1344)
print('src >5 at 40:',sum(k(q,40)>5 for q in D),'>6 at 36.7(22pt):',sum(k(q,36.7)>5 for q in D),' at 33.3(20pt) >6:',sum(k(q,33.3)>6 for q in D))
