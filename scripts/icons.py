"""Rasterize the original book mark into installable PNG icons."""
import struct
import zlib
from pathlib import Path

WEB = Path(__file__).resolve().parent.parent / 'web'

def chunk(tag, content):
    return struct.pack('>I',len(content)) + tag + content + struct.pack('>I',zlib.crc32(tag + content))

def color(x,y):
    if 132 <= x < 380 and 145 <= y < 352:
        if 325 <= x < 352 and y < 244 - max(0, 9 - abs(x-338)*.67):
            return bytes((172,112,80))
        if 252 <= x <= 260:
            return bytes((36,77,63))
        return bytes((245,238,220))
    return bytes((36,77,63))

for size in (192,512):
    raster = b''.join(b'\0' + b''.join(color(x*512/size,y*512/size) for x in range(size)) for y in range(size))
    data = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR',struct.pack('>IIBBBBB',size,size,8,2,0,0,0))
    data += chunk(b'IDAT',zlib.compress(raster,9)) + chunk(b'IEND',b'')
    (WEB / f'icon-{size}.png').write_bytes(data)
