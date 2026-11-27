import time
from collections import OrderedDict

class TTLCache:
    def __init__(self, maxsize=10, ttl_sec=60.0, clock=time.monotonic):
        self.maxsize = maxsize; self.ttl_sec = ttl_sec; self.clock = clock; self.d = OrderedDict()
    def set(self, k, v): self.d[k] = (v, self.clock())
    def get(self, k): return self.d.get(k, (None, 0))[0]
    def peek(self, k): return self.get(k)
