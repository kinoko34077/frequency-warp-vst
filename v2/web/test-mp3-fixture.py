# Generate original synthetic 512 Hz stereo PCM -> genuine MP3 using the
# runner's libmp3lame (test-only; no encoder shipped to the app).
import ctypes as c, math, sys
l=c.CDLL("libmp3lame.so.0")
l.lame_init.restype=c.c_void_p
p=l.lame_init()
assert p
def configure(name, value):
    fn=getattr(l,name);fn.argtypes=[c.c_void_p,c.c_int];fn.restype=c.c_int
    assert fn(p,value)==0
try:
    for n,v in [("lame_set_in_samplerate",48000),("lame_set_num_channels",2),("lame_set_brate",128),("lame_set_bWriteVbrTag",0)]:
        configure(n,v)
    l.lame_init_params.argtypes=[c.c_void_p];assert l.lame_init_params(p)==0
    frames=48000*8
    left=(c.c_short*frames)(*(round(8192*math.cos(2*math.pi*512*i/48000)) for i in range(frames)))
    right=(c.c_short*frames)(*(round(8192*math.sin(2*math.pi*512*i/48000)) for i in range(frames)))
    buf=(c.c_ubyte*(int(1.25*frames)+7200))()
    l.lame_encode_buffer.argtypes=[c.c_void_p,c.POINTER(c.c_short),c.POINTER(c.c_short),c.c_int,c.POINTER(c.c_ubyte),c.c_int]
    n=l.lame_encode_buffer(p,left,right,frames,buf,len(buf));assert n>0
    l.lame_encode_flush.argtypes=[c.c_void_p,c.POINTER(c.c_ubyte),c.c_int]
    with open(sys.argv[1],"wb") as out:
        out.write(bytes(buf[:n]))
        n=l.lame_encode_flush(p,buf,len(buf));assert n>=0
        out.write(bytes(buf[:n]))
finally:
    l.lame_close.argtypes=[c.c_void_p];l.lame_close(p)
