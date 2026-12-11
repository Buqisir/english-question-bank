import sys, zipfile, re, json
def inspect(path):
    z = zipfile.ZipFile(path); names = z.namelist()
    slides = sorted([n for n in names if re.match(r'ppt/slides/slide\d+\.xml$', n)], key=lambda n:int(re.findall(r'\d+',n)[0]))
    pres = z.read('ppt/presentation.xml').decode()
    sz = re.search(r'<p:sldSz cx="(\d+)" cy="(\d+)"', pres)
    r = {'file': path.split('/')[-1], 'bytes': sum(1 for _ in [0]) and __import__('os').path.getsize(path), 'slides': len(slides),
         'sldSz_in': [round(int(sz.group(1))/914400,3), round(int(sz.group(2))/914400,3)],
         'layouts': len([n for n in names if re.match(r'ppt/slideLayouts/slideLayout\d+\.xml$', n)]),
         'masters': len([n for n in names if re.match(r'ppt/slideMasters/slideMaster\d+\.xml$', n)]),
         'notes': len([n for n in names if re.match(r'ppt/notesSlides/notesSlide\d+\.xml$', n)]),
         'fonts_embedded': len([n for n in names if n.startswith('ppt/fonts/')]),
         'zip_stored': sum(1 for i in z.infolist() if i.compress_type == 0)}
    tot = {'textShapes':0,'pics':0,'tables':0,'clickEffects':0,'placeholders':0,'textChars':0}
    fonts=set(); per=[]
    for n in slides:
        s = z.read(n).decode()
        t = len(re.findall(r'<p:sp>', s)); p = len(re.findall(r'<p:pic>', s)); tb = len(re.findall(r'<a:tbl>', s)); c = len(re.findall(r'clickEffect', s))
        tot['textShapes']+=t; tot['pics']+=p; tot['tables']+=tb; tot['clickEffects']+=c; tot['placeholders']+=len(re.findall(r'<p:ph', s))
        tot['textChars'] += sum(len(x) for x in re.findall(r'<a:t>([^<]*)</a:t>', s))
        fonts |= set(re.findall(r'<a:(?:latin|ea) typeface="([^"]+)"', s))
        per.append({'shapes':t,'pics':p,'tables':tb,'clicks':c})
    r.update(tot); r['fonts']=sorted(fonts); r['perSlide']=per
    # 下划线、高亮
    allx=''.join(z.read(n).decode() for n in slides)
    r['underlineRuns']=len(re.findall(r'<a:rPr[^>]* u="sng"', allx)); r['highlightRuns']=len(re.findall(r'<a:highlight>', allx))
    r['underscoreBlanks']=len(re.findall(r'_{6,}', allx))
    return r
print(json.dumps([inspect(p) for p in sys.argv[1:]], ensure_ascii=False, indent=1))
