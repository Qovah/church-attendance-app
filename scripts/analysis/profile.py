import sys, re, collections

path = sys.argv[1]
lines = open(path, encoding='utf-8').read().split('\n')

# isolate sheet 1
end = next(i for i,l in enumerate(lines) if l.startswith('## Sheet: January'))
block = [l for l in lines[1:end] if l.strip()]
hdr = block[0].split('\t')
rows = [l.split('\t') for l in block[1:]]
print(f"COLUMNS ({len(hdr)}):")
for i,h in enumerate(hdr): print(f"  {i:2d} {h}")
print(f"\nDATA ROWS: {len(rows)}")

def col(i):
    return [ (r[i].strip() if i < len(r) else '') for r in rows ]

names = col(1)
print(f"\nNAMES: {len(names)} total, {len(set(n.lower() for n in names if n))} unique(lowercased), blank={sum(1 for n in names if not n)}")
dupes = [ (n,c) for n,c in collections.Counter(n.strip().lower() for n in names if n).items() if c>1 ]
print(f"EXACT DUPLICATE NAMES: {len(dupes)} names covering {sum(c for _,c in dupes)} rows")
for n,c in sorted(dupes, key=lambda x:-x[1])[:12]: print(f"   {c}x  {n}")

# fuzzy-ish: normalized (strip punctuation/spaces/titles)
def norm(n):
    n = n.lower()
    n = re.sub(r'\b(mr|mrs|ms|miss|dr|ps|pastor|rev|bishop|bro|sis|mad|madam)\.?\b','',n)
    n = re.sub(r'[^a-z]','',n)
    return n
nd = [ (n,c) for n,c in collections.Counter(norm(n) for n in names if n).items() if c>1 ]
print(f"NORMALIZED DUPLICATE NAMES: {len(nd)} names covering {sum(c for _,c in nd)} rows")

# phones
ph = col(2)
print(f"\nPHONE: blank={sum(1 for p in ph if not p)}")
pat = collections.Counter()
for p in ph:
    if not p: pat['(blank)'] += 1
    elif 'E+' in p or 'Excel' in p: pat['scientific-notation/corrupt'] += 1
    elif '/' in p or ',' in p: pat['two numbers in one cell'] += 1
    elif re.fullmatch(r'0\d{9}', p): pat['clean 0XXXXXXXXX'] += 1
    elif p.startswith('+233'): pat['+233 international'] += 1
    elif ' ' in p: pat['contains spaces'] += 1
    elif re.fullmatch(r'\d{9}', p): pat['9 digits (missing leading 0)'] += 1
    elif re.fullmatch(r'\d{10}', p): pat['10 digits other'] += 1
    else: pat[f'other'] += 1
for k,v in pat.most_common(): print(f"   {v:5d}  {k}")

# duplicate phones -> identity key quality
def nph(p):
    d = re.sub(r'\D','',p)
    if d.startswith('233'): d = '0'+d[3:]
    if len(d)==9: d = '0'+d
    return d
pn = [nph(p) for p in ph if p and 'E+' not in p]
pdupe = [(p,c) for p,c in collections.Counter(pn).items() if c>1 and len(p)==10]
print(f"   duplicate normalized phones: {len(pdupe)} numbers shared by multiple rows")

for idx in (4,5,6,9,18,19):
    c = collections.Counter(col(idx))
    print(f"\n[{idx}] {hdr[idx]!r} -> {len(c)} distinct")
    for k,v in c.most_common(14):
        print(f"   {v:5d}  {k!r}")

# fill rates
print("\nFILL RATE PER COLUMN:")
for i,h in enumerate(hdr):
    filled = sum(1 for v in col(i) if v)
    print(f"   {100*filled/len(rows):5.1f}%  {h[:60]}")
