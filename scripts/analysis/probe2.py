import sys, re, collections, datetime
path=sys.argv[1]
lines=open(path,encoding='utf-8').read().split('\n')
end=next(i for i,l in enumerate(lines) if l.startswith('## Sheet: January'))
block=[l for l in lines[1:end] if l.strip()]
rows=[l.split('\t') for l in block[1:]]
def g(r,i): return r[i].strip() if i<len(r) else ''

def nph(p):
    d=re.sub(r'\D','',p)
    if d.startswith('233'): d='0'+d[3:]
    if len(d)==9: d='0'+d
    return d if len(d)==10 else ''

by=collections.defaultdict(list)
for r in rows:
    p=nph(g(r,2))
    if p: by[p].append((g(r,1),g(r,4),g(r,6),g(r,5)))
shared={p:v for p,v in by.items() if len(v)>1}
samename=sum(1 for p,v in shared.items() if len({n.lower() for n,_,_,_ in v})==1)
print(f"shared phones: {len(shared)}  | same-name (true dupe record): {samename} | different names (family/shared handset): {len(shared)-samename}")
print("\n-- examples, SAME name (duplicate records):")
for p,v in list((p,v) for p,v in shared.items() if len({n.lower() for n,_,_,_ in v})==1)[:6]:
    print(f"  {p}: {v}")
print("\n-- examples, DIFFERENT names (families sharing a number):")
for p,v in list((p,v) for p,v in shared.items() if len({n.lower() for n,_,_,_ in v})>1)[:8]:
    print(f"  {p}: {[x[0] for x in v]}")

# timestamps
def xl(v):
    m=re.match(r'([\d.]+)',v)
    if not m: return None
    return datetime.date(1899,12,30)+datetime.timedelta(days=float(m.group(1)))
ds=[xl(g(r,0)) for r in rows]
ds=[d for d in ds if d]
print(f"\nREGISTRATIONS: {len(ds)} from {min(ds)} to {max(ds)}")
bym=collections.Counter(d.strftime('%Y-%m') for d in ds)
for k in sorted(bym): print(f"   {k}  {bym[k]:4d}  {'#'*min(60,bym[k])}")
# bulk-import marker
c=collections.Counter(d for d in ds)
print("\nTOP SINGLE DAYS (bulk entry days):")
for d,n in c.most_common(8): print(f"   {d}  {n}")
