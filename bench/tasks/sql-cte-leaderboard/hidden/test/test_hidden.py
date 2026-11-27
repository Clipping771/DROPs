import sqlite3, unittest
from analytics import top_spenders

class TestHidden(unittest.TestCase):
    def test_tie_ordering_by_id(self):
        conn = sqlite3.connect(":memory:")
        conn.execute("CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT)")
        conn.execute("CREATE TABLE orders (id INTEGER PRIMARY KEY, user_id INTEGER, amount INTEGER)")
        conn.executemany("INSERT INTO users VALUES (?, ?)", [(5, "E"), (2, "B")])
        self.assertEqual(top_spenders(conn), [(2, "B", 0, 1), (5, "E", 0, 1)])
