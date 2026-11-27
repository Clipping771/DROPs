import threading, unittest
from cache import TTLCache

class TestHidden(unittest.TestCase):
    def test_thread_safety(self):
        c = TTLCache(maxsize=50, ttl_sec=5.0)
        errs = []
        def w(i):
            try:
                for j in range(100): c.set(f"{i}:{j}", j); c.get(f"{i}:{j}")
            except Exception as e: errs.append(e)
        ts = [threading.Thread(target=w, args=(i,)) for i in range(6)]
        for t in ts: t.start()
        for t in ts: t.join()
        self.assertEqual(errs, [])
