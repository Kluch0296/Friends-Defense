import sys, math, random
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageChops
random.seed(7); np.random.seed(7)
SS=4; N=320; S=N*SS
out=sys.argv[1]
u=SS

def noise(w,h,scale,octaves=4):
    acc=np.zeros((h,w),np.float32); amp=1.0; tot=0.0
    for o in range(octaves):
        gw=max(2,int(w/scale)+2); gh=max(2,int(h/scale)+2)
        g=np.random.rand(gh,gw).astype(np.float32)
        im=Image.fromarray((g*255).astype(np.uint8)).resize((w,h),Image.BICUBIC)
        acc+=np.asarray(im,np.float32)/255*amp; tot+=amp; amp*=.5; scale/=2
    return acc/tot

def aniso(w,h,sx,sy,octaves=3):
    acc=np.zeros((h,w),np.float32); amp=1.0; tot=0.0
    for o in range(octaves):
        gw=max(2,int(w/sx)+2); gh=max(2,int(h/sy)+2)
        g=np.random.rand(gh,gw).astype(np.float32)
        acc+=np.asarray(Image.fromarray((g*255).astype(np.uint8)).resize((w,h),Image.BICUBIC),np.float32)/255*amp
        tot+=amp; amp*=.5; sx/=2; sy/=2
    return acc/tot
def wood(w,h,base,dark,light,vertical=True,grain=6):
    # grain lines run along the board: vertical boards have lines that vary across x and stretch along y
    along,across=(h,w) if vertical else (w,h)
    n=aniso(w,h,6*SS,max(h,w)/2) if vertical else aniso(w,h,max(h,w)/2,6*SS)
    yy,xx=np.mgrid[0:h,0:w].astype(np.float32)
    coord=xx if vertical else yy
    stripes=(np.sin(coord/(grain*SS*.35)*math.pi + n*10)+1)/2
    fine=aniso(w,h,1.2*SS,40*SS) if vertical else aniso(w,h,40*SS,1.2*SS)
    t=(stripes*0.45+fine*0.35+n*0.2)[...,None]
    base=np.array(base,np.float32); dark=np.array(dark,np.float32); light=np.array(light,np.float32)
    col=np.where(t<.5, dark+(base-dark)*(t/.5), base+(light-base)*((t-.5)/.5))
    a=np.full((h,w,1),255,np.float32)
    return Image.fromarray(np.concatenate([col,a],2).clip(0,255).astype(np.uint8),'RGBA')

def mask_rect(box,r=0):
    m=Image.new('L',(S,S),0); ImageDraw.Draw(m).rounded_rectangle([int(v) for v in box],radius=int(r),fill=255); return m
def mask_ellipse(box):
    m=Image.new('L',(S,S),0); ImageDraw.Draw(m).ellipse([int(v) for v in box],fill=255); return m
def off(m,dx,dy):
    return ImageChops.offset(m,int(dx),int(dy))

canvas=Image.new('RGBA',(S,S),(0,0,0,0))
def paste(tex,m):
    canvas.paste(tex,(0,0),m)
def fill(color,m):
    canvas.paste(Image.new('RGBA',(S,S),color),(0,0),m)
def shade(m,amount,blur,offset=(0,0),color=(0,0,0)):
    sh=m.filter(ImageFilter.GaussianBlur(blur)) if blur>0 else m
    sh=off(sh,*offset)
    layer=Image.new('RGBA',(S,S),color+(0,))
    layer.putalpha(sh.point(lambda v:int(v*amount)))
    canvas.alpha_composite(layer)
def highlight(m,dx,dy,amount,color):
    shade(ImageChops.subtract(m,off(m,dx,dy)),amount,.6*u,(0,0),color)

M=24*u
outer=mask_rect((M,M,S-M,S-M),10*u)
shade(outer,.55,10*u,(5*u,7*u))

# outer frame
paste(wood(S,S,(112,72,40),(62,38,20),(150,102,58),vertical=False,grain=5),outer)
I=M+32*u
inner=mask_rect((I,I,S-I,S-I),4*u)
sm=Image.new('L',(S,S),0); d=ImageDraw.Draw(sm)
d.rectangle((M,I,I,S-I),fill=255); d.rectangle((S-I,I,S-M,S-I),fill=255)
paste(wood(S,S,(112,72,40),(62,38,20),(150,102,58),vertical=True,grain=5),ImageChops.multiply(sm,outer))
highlight(outer,3*u,3*u,.45,(255,220,160))

# plank deck
pw=22*u
x=I
while x<S-I:
    tone=random.uniform(-14,14)
    plank=wood(pw,S-2*I,(168+tone,122+tone,74+tone),(118+tone,80+tone,44+tone),(196+tone,150+tone,98+tone),vertical=True,grain=9)
    pm=Image.new('L',(S,S),0); pm.paste(255,(x,I,min(x+pw,S-I),S-I))
    tex=Image.new('RGBA',(S,S)); tex.paste(plank,(x,I))
    canvas.paste(tex,(0,0),ImageChops.multiply(pm,inner))
    x+=pw
seams=Image.new('L',(S,S),0); d=ImageDraw.Draw(seams)
x=I+pw
while x<S-I:
    d.line((x,I,x,S-I),fill=255,width=2*u); x+=pw
for k,xx in enumerate(range(I,S-I,pw)):
    yj=I+int((0.25+0.5*((k*37)%10)/10)*(S-2*I))
    d.line((xx,yj,xx+pw,yj),fill=255,width=2*u)
shade(ImageChops.multiply(seams,inner),.75,.6*u,(0,0),(40,22,10))
nd=Image.new('L',(S,S),0); d=ImageDraw.Draw(nd)
for xx in range(I,S-I,pw):
    for yy in (I+10*u,S-I-10*u):
        for dx in (6*u,pw-6*u):
            d.ellipse((xx+dx-2*u,yy-2*u,xx+dx+2*u,yy+2*u),fill=255)
shade(ImageChops.multiply(nd,inner),.8,0,(0,0),(55,50,48))
ring=ImageChops.subtract(Image.new('L',(S,S),255),inner)
shade(ImageChops.multiply(ring.filter(ImageFilter.GaussianBlur(9*u)),inner),.8,0)

# trapdoor with ladder (lower-left)
hx0,hy0=I+14*u,S-I-72*u; hx1,hy1=hx0+56*u,hy0+56*u
hole=mask_rect((hx0,hy0,hx1,hy1),3*u)
fill((24,15,9,255),hole)
ld=Image.new('RGBA',(S,S),(0,0,0,0)); d=ImageDraw.Draw(ld)
r1,r2=hx0+14*u,hx1-14*u
d.rectangle((r1-4*u,hy0,r1,hy1),fill=(118,80,46,255)); d.rectangle((r2,hy0,r2+4*u,hy1),fill=(118,80,46,255))
for k in range(4):
    yy=hy0+8*u+k*12*u; c=int(160-k*30)
    d.rectangle((r1,yy,r2,yy+4*u),fill=(c,int(c*.68),int(c*.4),255))
ld.putalpha(ImageChops.multiply(ld.getchannel('A'),hole))
canvas.alpha_composite(ld)
shade(ImageChops.multiply(ImageChops.subtract(Image.new('L',(S,S),255),hole).filter(ImageFilter.GaussianBlur(7*u)),hole),.95,0)
rim=ImageChops.subtract(mask_rect((hx0-4*u,hy0-4*u,hx1+4*u,hy1+4*u),5*u),hole)
fill((164,120,50,255),rim)
highlight(rim,2*u,2*u,.6,(255,226,140))
# open lid lying to the right of the hatch
lm=mask_rect((hx1+10*u,hy0,hx1+64*u,hy1),3*u)
shade(lm,.5,3*u,(3*u,4*u))
paste(wood(S,S,(150,104,60),(96,62,32),(182,134,82),vertical=True,grain=7),lm)
fill((70,64,60,255),mask_rect((hx1+10*u,hy0+9*u,hx1+64*u,hy0+15*u),1*u))
fill((70,64,60,255),mask_rect((hx1+10*u,hy1-15*u,hx1+64*u,hy1-9*u),1*u))
fill((196,150,64,255),mask_ellipse((hx1+52*u,hy0+23*u,hx1+60*u,hy0+33*u)))

# ammo crate (upper-right)
bx0,by0=S-I-60*u,I+14*u
bm=mask_rect((bx0,by0,bx0+46*u,by0+34*u),3*u)
shade(bm,.5,3*u,(3*u,4*u))
paste(wood(S,S,(138,94,52),(90,58,30),(170,124,74),vertical=False,grain=6),bm)
fill((84,80,78,255),mask_rect((bx0+9*u,by0,bx0+14*u,by0+34*u)))
fill((84,80,78,255),mask_rect((bx0+32*u,by0,bx0+37*u,by0+34*u)))
highlight(bm,2*u,2*u,.4,(255,220,170))

def log_end(cx,cy,r,brass=False):
    m=mask_ellipse((cx-r,cy-r,cx+r,cy+r))
    shade(m,.55,2*u,(2*u,3*u))
    fill((96,62,34,255),m)
    m2=mask_ellipse((cx-r*.78,cy-r*.78,cx+r*.78,cy+r*.78))
    fill((186,140,86,255),m2)
    rd=Image.new('L',(S,S),0); d=ImageDraw.Draw(rd)
    for k in (.55,.3):
        d.ellipse((cx-r*k,cy-r*k,cx+r*k,cy+r*k),outline=255,width=max(1,int(1.3*u)))
    shade(rd,.45,0,(0,0),(110,70,36))
    highlight(m2,r*.25,r*.25,.35,(255,230,180))
    if brass:
        band=ImageChops.subtract(m,m2)
        fill((170,126,52,255),band)
        highlight(band,1.5*u,1.5*u,.7,(255,228,140))

mid=(M+I)//2
span=S-2*mid
for k in range(1,7):
    t=mid+span*k/7
    for (cx,cy) in ((t,mid),(t,S-mid),(mid,t),(S-mid,t)):
        log_end(int(cx),int(cy),9*u)

# brass corner brackets on the frame
br=Image.new('L',(S,S),0); d=ImageDraw.Draw(br)
L=46*u; W=6*u
for sx,sy in ((1,1),(-1,1),(1,-1),(-1,-1)):
    ox=M if sx==1 else S-M; oy=M if sy==1 else S-M
    xs=sorted([ox+sx*30*u,ox+sx*(30*u+L)]); ys=sorted([oy+sy*3*u,oy+sy*(3*u+W)])
    d.rectangle((xs[0],ys[0],xs[1],ys[1]),fill=255)
    xs=sorted([ox+sx*3*u,ox+sx*(3*u+W)]); ys=sorted([oy+sy*30*u,oy+sy*(30*u+L)])
    d.rectangle((xs[0],ys[0],xs[1],ys[1]),fill=255)
fill((176,130,54,255),br)
highlight(br,1.5*u,1.5*u,.7,(255,232,150))

for (cx,cy) in ((mid,mid),(S-mid,mid),(mid,S-mid),(S-mid,S-mid)):
    log_end(cx,cy,25*u,brass=True)
    for a in range(0,360,60):
        rx=cx+math.cos(math.radians(a))*22*u; ry=cy+math.sin(math.radians(a))*22*u
        fill((232,198,112,255),mask_ellipse((rx-2*u,ry-2*u,rx+2*u,ry+2*u)))

# red pennant on the upper-left post
cx,cy=mid,mid
fl=Image.new('L',(S,S),0); d=ImageDraw.Draw(fl)
top=[];bot=[]
for k in range(41):
    t=k/40; x=cx+4*u+t*72*u; y=cy+math.sin(t*math.pi*1.7)*6*u*t
    top.append((x,y-(1-t*.85)*12*u)); bot.append((x,y+(1-t*.85)*12*u))
notch=(cx+4*u+60*u,cy+math.sin(1.7*math.pi*.83)*6*u*.83)
d.polygon(top+[notch]+bot[::-1],fill=255)
shade(fl,.45,3*u,(4*u,6*u))
fn=noise(S,S,S/6)
flag=np.zeros((S,S,4),np.float32); flag[...,0]=170; flag[...,1]=36; flag[...,2]=30; flag[...,3]=255
flag[...,:3]*=(0.72+0.5*fn[...,None])
canvas.paste(Image.fromarray(flag.clip(0,255).astype(np.uint8),'RGBA'),(0,0),fl)
highlight(fl,0,3*u,.35,(255,190,160))
fill((60,40,24,255),mask_ellipse((cx-6*u,cy-6*u,cx+6*u,cy+6*u)))
fill((226,190,100,255),mask_ellipse((cx-4*u,cy-4*u,cx+4*u,cy+4*u)))

res=canvas.resize((N,N),Image.LANCZOS)
a=np.asarray(res).copy(); a[...,3]=np.where(a[...,3]<3,0,a[...,3]); res=Image.fromarray(a,'RGBA')
res.save(out,optimize=True)
bg=Image.new('RGBA',(N*2,N),(90,110,70,255)); bg.alpha_composite(res,(0,0))
small=res.resize((40,40),Image.LANCZOS)
for k,size in enumerate((40,64,96)):
    bg.alpha_composite(res.resize((size,size),Image.LANCZOS),(N+20+k*100,40))
bg.save(out.replace('.png','-preview.png'))
