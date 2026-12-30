#!/usr/bin/env python3
import json, os, subprocess, urllib.request, urllib.parse
# --- Composers of Mercury audio (v1.0.2) ---
# Free/public-domain recordings; licenses/credits in js/audio.js.
# Generates trimmed excerpts and removes the old NASA plasma-wave clips
# (not Mercury audio). Runs in the release workflow, which commits results.
def composer_audio():
    import glob
    snd = "app/src/main/assets/sounds"
    os.makedirs(snd, exist_ok=True)
    tracks = [
        ("01-debussy-clair-de-lune.mp3", "https://upload.wikimedia.org/wikipedia/commons/b/be/Clair_de_lune_%28Claude_Debussy%29_Suite_bergamasque.ogg", 2, 118),
        ("02-rachmaninoff-etude-tableau.mp3", "https://upload.wikimedia.org/wikipedia/commons/8/8a/Sergei_Rachmaninoff_-_Etudes-Tableaux%2C_Op._39%2C_No._5.oga", 0, 105),
        ("03-beethoven-moonlight.mp3", "https://upload.wikimedia.org/wikipedia/commons/4/48/Ludwig_van_Beethoven_-_sonata_no._14_in_c_sharp_minor_%27moonlight%27%2C_op._27_no._2_-_i._adagio_sostenuto.ogg", 2, 118),
        ("04-prokofiev-suggestion-diabolique.mp3", "https://archive.org/download/Prokofiev-2VirtuosoPianoPiecesArrangedForAcousticGuitar/ProkofievSuggestionDiabolique.mp3", 0, 105),
    ]
    old = ["01-whistler-waves.mp3","02-chorus-waves.mp3","03-spooky-saturn.mp3",
           "04-saturn-radio-waves.mp3","05-enceladus-plumes.mp3","06-jupiter-lightning.mp3"]
    if all(os.path.exists(os.path.join(snd, t[0])) for t in tracks) and not any(os.path.exists(os.path.join(snd, o)) for o in old):
        print("composer audio present"); return
    for name, url, start, dur in tracks:
        tmp = "/tmp/" + name + ".src"
        req = urllib.request.Request(url, headers={"User-Agent": "MercuryAtlas/1.0.2"})
        with urllib.request.urlopen(req) as r, open(tmp, "wb") as f:
            f.write(r.read())
        subprocess.run(["ffmpeg","-y","-v","error","-ss",str(start),"-t",str(dur),"-i",tmp,
            "-af", f"loudnorm=I=-18:TP=-2:LRA=11,afade=t=in:st=0:d=2,afade=t=out:st={dur-3}:d=3",
            "-codec:a","libmp3lame","-b:a","96k","-ar","44100","-ac","2",
            os.path.join(snd, name)], check=True)
        print("composer track", name)
    for o in old:
        p = os.path.join(snd, o)
        if os.path.exists(p): os.remove(p); print("removed old plasma clip", o)
composer_audio()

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
