#!/usr/bin/env python3
import json, os, subprocess, urllib.request, urllib.parse
def get(url, out):
    os.makedirs(os.path.dirname(out), exist_ok=True)
    urllib.request.urlretrieve(url, out)
# tiles
if not os.path.exists("app/src/main/assets/tiles/global/5/0/0.webp"):
    get("https://asc-pds-services.s3.us-west-2.amazonaws.com/mosaic/Mercury_MESSENGER_ClrMosaic_global_665m_v3.tif","/tmp/moon8k.tif")
    from PIL import Image
    Image.MAX_IMAGE_PIXELS=None
    im=Image.open("/tmp/moon8k.tif").convert("RGB")
    for z in range(1,6):
        nx,ny=2**z,2**(z-1)
        r=im.resize((nx*512,ny*512),Image.LANCZOS)
        for x in range(nx):
            os.makedirs(f"app/src/main/assets/tiles/global/{z}/{x}",exist_ok=True)
            for y in range(ny):
                r.crop((x*512,y*512,(x+1)*512,(y+1)*512)).save(f"app/src/main/assets/tiles/global/{z}/{x}/{y}.webp",quality=82)
    print("tiles done")
# images by nasa_id
def fetch_image(nasa_id,out,maxpx):
    if os.path.exists(out): return
    api="https://images-api.nasa.gov/asset/"+urllib.parse.quote(nasa_id)
    with urllib.request.urlopen(api) as resp: items=json.load(resp)["collection"]["items"]
    jpgs=[i["href"] for i in items if i["href"].lower().endswith((".jpg",".jpeg"))]
    if not jpgs: print("no jpg",nasa_id); return
    get(jpgs[0].replace(" ","%20"),"/tmp/img.jpg")
    os.makedirs(os.path.dirname(out),exist_ok=True)
    subprocess.run(["ffmpeg","-y","-v","error","-i","/tmp/img.jpg","-vf",f"scale='min({maxpx},iw)':-2","-q:v","3",out],check=True)
credits=json.load(open("docs/highres/CREDITS.json"))
for pid,c in credits.items(): fetch_image(c["nasa_id"],f"docs/highres/{pid}.jpg",2048)
gal=json.load(open("docs/highres/gallery/MANIFEST.json"))
for pid,arr in gal.items():
    for e in arr: fetch_image(e["nasa_id"],"docs/highres/gallery/"+e["file"],3000)
more=json.load(open("docs/highres/more/MANIFEST.json"))
for e in more: fetch_image(e["nasa_id"],"docs/highres/more/"+e["file"],3000)
print("images done")
