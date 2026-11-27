import sqlite3, unittest
from repo import search_users

class TestHidden(unittest.TestCase):
    def test_allows_id_sort(self):
        conn = sqlite3.connect(":memory:")
        conn.execute("CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT)")
        conn.executemany("INSERT INTO users (name) VALUES (?)", [("z",), ("a",)])
        self.assertEqual([r[1] for r in search_users(conn, "", "id")], ["z", "a"])
