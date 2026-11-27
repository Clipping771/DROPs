import time, unittest
from cache import TTLCache

class TestCache(unittest.TestCase):
    def test_lru_ttl_and_peek(self):
        c = TTLCache(maxsize=2, ttl_sec=0.05)
        c.set("a", 1); c.set("b", 2)
        self.assertEqual(c.peek("a"), 1)
        c.set("c", 3)
        self.assertIsNone(c.get("a"))
        time.sleep(0.06)
        self.assertIsNone(c.get("b"))

    def test_fake_clock_expiry_and_refresh(self):
        now = [100.0]
        c = TTLCache(maxsize=2, ttl_sec=10.0, clock=lambda: now[0])
        c.set("a", 1)
        now[0] = 106.0
        c.set("a", 2)  # refresh TTL
        now[0] = 112.0
        self.assertEqual(c.get("a"), 2)
        now[0] = 117.0
        self.assertIsNone(c.get("a"))
