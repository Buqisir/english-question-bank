import sys,glob
from PIL import Image
files=sorted(glob.glob(sys.argv[1]));cols=int(sys.argv[3]) if len(sys.argv)>3 else 4
ims=[Image.open(f).convert('RGB') for f in files];w=max(i.width for i in ims);h=max(i.height for i in ims)
rows=(len(ims)+cols-1)//cols;S=Image.new('RGB',(cols*w+(cols+1)*8,rows*h+(rows+1)*8),'#555')
for k,i in enumerate(ims):S.paste(i,(8+(k%cols)*(w+8),8+(k//cols)*(h+8)))
S.save(sys.argv[2]);print(S.size)
