import math, os, io, time, urllib.request, concurrent.futures
from PIL import Image
BASE='https://trek.nasa.gov/tiles/Mars/EQ/JEZ_hirise_soc_006_orthoMosaic_25cm_Eqc_latTs0_lon0_first_dd/1.0.0/default/default028mm'
OUT='/home/user/ares-atlas/assets/tiles/jezero'
lo,la,hi,ha=77.2229331,18.3067994,77.583964,18.669315
def rng(z, lo=lo,la=la,hi=hi,ha=ha):
    cols=2**(z+1); rows=2**z
    x0=math.floor((lo+180)/360*cols); x1=math.floor((hi+180)/360*cols)
    y0=math.floor((90-ha)/180*rows); y1=math.floor((90-la)/180*rows)
    return x0,x1,y0,y1
jobs=[]
for z in (11,12,13,14):
    x0,x1,y0,y1=rng(z)
    jobs += [(z,x,y) for x in range(x0,x1+1) for y in range(y0,y1+1)]
# z15 detail around Perseverance / delta and Octavia Butler landing
z=15
cx=math.floor((77.4508+180)/360*2**(z+1)); cy=math.floor((90-18.4447)/180*2**z)
for x in range(cx-8,cx+9):
    for y in range(cy-8,cy+9): jobs.append((z,x,y))
print('jobs',len(jobs),flush=True)
t0=time.time(); ok=0; fail=[]
def one(job):
    z,x,y=job
    url=f'{BASE}/{z}/{y}/{x}.png'
    path=os.path.join(OUT,str(z),str(x),f'{y}.webp')
    # always refresh (preserve alpha channel from NASA PNGs)
    for attempt in range(4):
        try:
            req=urllib.request.Request(url,headers={'User-Agent':'AresAtlas/1.0 (NASA Mars Trek imagery)'})
            data=urllib.request.urlopen(req,timeout=25).read()
            im=Image.open(io.BytesIO(data)).convert('RGBA')
            os.makedirs(os.path.dirname(path),exist_ok=True)
            im.save(path,'WEBP',quality=86,method=4)
            return ('ok',job)
        except Exception as e:
            err=str(e); time.sleep(0.6*(attempt+1))
    return ('fail',job,err)
with concurrent.futures.ThreadPoolExecutor(max_workers=24) as ex:
    for i,r in enumerate(ex.map(one,jobs)):
        if r[0]=='fail': fail.append(r)
        else: ok+=1
        if i and i%200==0: print(i,'ok',ok,'fail',len(fail),'t',round(time.time()-t0,1),flush=True)
print('DONE ok/skip',ok,'fail',len(fail),'t',round(time.time()-t0,1),flush=True)
for f in fail[:15]: print(f,flush=True)
