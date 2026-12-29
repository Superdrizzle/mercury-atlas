from PIL import Image
Image.MAX_IMAGE_PIXELS = None
import os, io, time
SRC='/tmp/mars_global.jpg'; OUT='/home/user/ares-atlas/assets/tiles/global'
t0=time.time()
im=Image.open(SRC).convert('RGB')
# 512px tiles, native zoom 0..4 -> world 16384 x 8192 at z4
for z in range(4,-1,-1):
    cols=2**(z+1); rows=2**z; tw=512
    W=cols*tw; H=rows*tw
    level=im.resize((W,H), Image.Resampling.LANCZOS)
    d=os.path.join(OUT,str(z))
    for x in range(cols):
        os.makedirs(os.path.join(d,str(x)),exist_ok=True)
        for y in range(rows):
            tile=level.crop((x*tw,y*tw,(x+1)*tw,(y+1)*tw))
            tile.save(os.path.join(d,str(x),f'{y}.webp'),'WEBP',quality=82,method=4)
    print('z',z,'tiles',cols*rows,'t',round(time.time()-t0,1),flush=True)
print('done',round(time.time()-t0,1))
