import sqlite3, unittest
from analytics import top_spenders

class TestAnalytics(unittest.TestCase):
    def test_ties_and_zero_orders(self):
        conn = sqlite3.connect(":memory:")
        conn.execute("CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT)")
        conn.execute("CREATE TABLE orders (id INTEGER PRIMARY KEY, user_id INTEGER, amount INTEGER)")
        conn.executemany("INSERT INTO users VALUES (?, ?)", [(1, "A"), (2, "B"), (3, "C")])
        conn.executemany("INSERT INTO orders VALUES (?, ?, ?)", [(1, 1, 50), (2, 2, 50)])
        self.assertEqual(top_spenders(conn), [(1, "A", 50, 1), (2, "B", 50, 1), (3, "C", 0, 2)])
