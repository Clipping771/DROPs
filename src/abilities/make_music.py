# Music of DROPs: writes a stereo loop without a seam (wav). uv run --no-project --python 3.12 --with numpy python make_music.py out.wav
# Change bpm, the four chords (bass note, notes of the chord; 60 is the middle C) and which instruments play in which bar.
import numpy as np,wave,sys
R=44100;bpm=96;b=60/bpm;n=int(R*b*32);L=np.zeros((n+R*3,2));rng=np.random.default_rng(1);hz=lambda m:440*2**((m-69)/12)
def put(x,t,pan=0,g=1):
    i=int(t*R);x=x[:len(L)-i];L[i:i+len(x),0]+=x*g*(1-pan)**.5;L[i:i+len(x),1]+=x*g*(1+pan)**.5
def T(d):return np.arange(int(R*d))/R
def pad(m,d):t=T(d+.8);e=np.minimum(1,t/.5)*np.minimum(1,np.maximum(0,(d+.8-t)/.8));return sum(np.sin(2*np.pi*hz(m)*k*(1+dt)*t)/k**1.6 for k in range(1,7) for dt in(-.003,.003))*e
def pluck(m,d=.9):t=T(d);return sum(np.sin(2*np.pi*hz(m)*k*t)*np.exp(-t*(3+2.2*k))/k for k in range(1,8))
def bass(m,d):t=T(d);return np.tanh(2*np.sin(2*np.pi*hz(m)*t))*np.exp(-t*2.5)*np.minimum(1,t/.005)
def kick():t=T(.35);return np.sin(2*np.pi*(48*t+ 9*(1-np.exp(-t*30))))*np.exp(-t*10)
def snare():t=T(.25);return (rng.normal(size=len(t))*.6+np.sin(2*np.pi*190*t)*.5)*np.exp(-t*17)
def hat():t=T(.06);x=rng.normal(size=len(t));return np.diff(x,prepend=0)*np.exp(-t*70)
for bar,(root,ch) in enumerate([(45,(57,60,64,67)),(41,(57,60,65,69)),(48,(55,60,64,67)),(43,(55,59,62,67))]*2):
    s=bar*4*b
    for m in ch:put(pad(m,4*b),s,(m%3-1)*.4,.035)
    for i in range(8):put(pluck(ch[(i*3+bar)%4]+12),s+i*b/2,.5*(-1)**i,.10)
    for i in(0,1.5,2,3.5):put(bass(root,.6),s+i*b,0,.17)
    if bar>=2:
        for i in(0,2,2.5):put(kick(),s+i*b,0,.55)
        for i in(1,3):put(snare(),s+i*b,0,.22)
        for i in range(8):put(hat(),s+i*b/2+(.03 if i%2 else 0),.3,.08)
L[:len(L)-n]+=L[n:][:len(L)-n];L=L[:n];L=np.tanh(L*1.2);L*=.89/abs(L).max()
w=wave.open(sys.argv[1] if len(sys.argv)>1 else 'loop.wav','wb');w.setnchannels(2);w.setsampwidth(2);w.setframerate(R);w.writeframes((L*32767).astype('<i2').tobytes());w.close();print('MUSIC',round(n/R,1),'s peak',abs(L).max().round(2),'rms',(L**2).mean().__pow__(.5).round(3),'step at the seam',abs(L[0]-L[-1]).max().round(3))
