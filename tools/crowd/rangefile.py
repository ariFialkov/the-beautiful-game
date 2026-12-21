import io, requests, os
os.environ.setdefault('REQUESTS_CA_BUNDLE', '/root/.ccr/ca-bundle.crt')
S = requests.Session()
class RangeFile(io.RawIOBase):
    """A read-only, seekable view of a remote file through HTTP range requests (blocks cached)."""
    def __init__(self, url, block=1 << 20):
        r = S.head(url, allow_redirects=True, timeout=60); r.raise_for_status()
        self.url = r.url; self.size = int(r.headers['content-length']); self.pos = 0; self.block = block; self.cache = {}; self.fetched = 0
    def readable(self): return True
    def seekable(self): return True
    def tell(self): return self.pos
    def seek(self, off, whence=0):
        self.pos = off if whence == 0 else self.pos + off if whence == 1 else self.size + off; return self.pos
    def _blk(self, i):
        if i not in self.cache:
            a = i * self.block; b = min(self.size, a + self.block) - 1
            for _ in range(4):
                try:
                    r = S.get(self.url, headers={'Range': f'bytes={a}-{b}'}, timeout=120); r.raise_for_status(); break
                except Exception as e: err = e
            else: raise err
            self.cache[i] = r.content; self.fetched += len(r.content)
            if len(self.cache) > 600: self.cache.pop(next(iter(self.cache)))
        return self.cache[i]
    def read(self, n=-1):
        if n < 0: n = self.size - self.pos
        n = max(0, min(n, self.size - self.pos)); out = bytearray()
        while n > 0:
            i = self.pos // self.block; o = self.pos - i * self.block; d = self._blk(i)[o:o + n]
            out += d; self.pos += len(d); n -= len(d)
        return bytes(out)
    def readinto(self, b):
        d = self.read(len(b)); b[:len(d)] = d; return len(d)
