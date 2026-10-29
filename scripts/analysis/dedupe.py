import sys, re, csv, difflib, collections

path, out = sys.argv[1], sys.argv[2]
lines = open(path, encoding='utf-8').read().split('\n')
end = next(i for i,l in enumerate(lines) if l.startswith('## Sheet: January'))
block = [l for l in lines[1:end] if l.strip()]
rows = [l.split('\t') for l in block[1:]]
def g(r,i): return (r[i].strip() if i < len(r) else '')

TITLES = r'\b(mr|mrs|ms|miss|dr|ps|pastor|rev|bishop|bro|sis|mad|madam|elder|deacon|evang|prophet)\b'
def clean_name(n):
    s = n.lower().replace('.',' ')
    s = re.sub(TITLES,' ',s)
    s = re.sub(r'[^a-z\s-]',' ',s)
    return ' '.join(s.split())
def tokens(n): return tuple(sorted(t for t in clean_name(n).split() if len(t)>1))
def nph(p):
    d = re.sub(r'\D','',p)
    if d.startswith('233'): d='0'+d[3:]
    if len(d)==9: d='0'+d
    return d if len(d)==10 else ''

recs=[]
for i,r in enumerate(rows):
    name=g(r,1)
    recs.append(dict(row=i+2, name=name, clean=clean_name(name), tok=tokens(name),
        phones={x for x in (nph(p) for p in re.split(r'[/,]', g(r,2))+re.split(r'[/,]', g(r,3))) if x},
        gender=g(r,4), month=g(r,5), age=g(r,6), addr=g(r,7), marital=g(r,9)))

# candidate pairs: share a phone, OR share a surname-ish token set, OR high name similarity
cand=set()
byphone=collections.defaultdict(list)
for r in recs:
    for p in r['phones']: byphone[p].append(r['row'])
for p,v in byphone.items():
    if len(v)>1:
        for a in range(len(v)):
            for b in range(a+1,len(v)): cand.add((min(v[a],v[b]),max(v[a],v[b])))
bytok=collections.defaultdict(list)
for r in recs: bytok[r['tok']].append(r['row'])
for t,v in bytok.items():
    if len(v)>1 and t:
        for a in range(len(v)):
            for b in range(a+1,len(v)): cand.add((min(v[a],v[b]),max(v[a],v[b])))
# blocking on first 4 chars of any token for fuzzy
blk=collections.defaultdict(list)
for r in recs:
    for t in r['tok']: blk[t[:4]].append(r['row'])
by={r['row']:r for r in recs}
for k,v in blk.items():
    if len(v)>60: continue
    for a in range(len(v)):
        for b in range(a+1,len(v)):
            x,y=by[v[a]],by[v[b]]
            if difflib.SequenceMatcher(None,x['clean'],y['clean']).ratio()>0.86:
                cand.add((min(x['row'],y['row']),max(x['row'],y['row'])))

def score(x,y):
    s=0.0; why=[]
    if x['phones'] & y['phones']: s+=0.45; why.append('same phone')
    if x['tok']==y['tok'] and x['tok']:
        if x['clean']!=y['clean']: s+=0.40; why.append('same name tokens, different order')
        else: s+=0.40; why.append('identical name')
    else:
        r=difflib.SequenceMatcher(None,x['clean'],y['clean']).ratio()
        if r>0.86: s+=0.25+0.1*(r-0.86)/0.14; why.append(f'name similarity {r:.2f}')
    if x['gender'] and x['gender']==y['gender']: s+=0.05; why.append('same gender')
    elif x['gender'] and y['gender'] and x['gender']!=y['gender']: s-=0.35; why.append('DIFFERENT gender')
    if x['month'] and x['month']==y['month']: s+=0.12; why.append('same birth month')
    elif x['month'] and y['month'] and x['month']!=y['month']: s-=0.30; why.append('DIFFERENT birth month')
    if x['addr'] and y['addr'] and difflib.SequenceMatcher(None,x['addr'].lower(),y['addr'].lower()).ratio()>0.8:
        s+=0.08; why.append('similar address')
    return max(0,min(1,s)), '; '.join(why)

out_rows=[]
for a,b in sorted(cand):
    x,y=by[a],by[b]
    s,why=score(x,y)
    if s<0.45: continue
    verdict='LIKELY SAME PERSON' if s>=0.80 else ('PROBABLE — review' if s>=0.62 else 'POSSIBLE — review')
    out_rows.append(dict(score=round(s,2), verdict=verdict,
        row_a=a, name_a=x['name'], phone_a='|'.join(sorted(x['phones'])), gender_a=x['gender'], month_a=x['month'], age_a=x['age'], addr_a=x['addr'],
        row_b=b, name_b=y['name'], phone_b='|'.join(sorted(y['phones'])), gender_b=y['gender'], month_b=y['month'], age_b=y['age'], addr_b=y['addr'],
        reasons=why))
out_rows.sort(key=lambda r:-r['score'])
with open(out,'w',newline='',encoding='utf-8') as f:
    w=csv.DictWriter(f,fieldnames=list(out_rows[0].keys())); w.writeheader(); w.writerows(out_rows)

print(f"candidate pairs scored: {len(cand)}  -> above threshold: {len(out_rows)}")
b=collections.Counter(r['verdict'] for r in out_rows)
for k,v in b.most_common(): print(f"   {v:4d}  {k}")
print(f"\nwritten: {out}\n")
print("TOP 18:")
for r in out_rows[:18]:
    print(f"  {r['score']:.2f} {r['verdict'][:18]:18s} r{r['row_a']:<5d}{r['name_a'][:26]:28s} | r{r['row_b']:<5d}{r['name_b'][:26]:28s} | {r['reasons'][:62]}")
