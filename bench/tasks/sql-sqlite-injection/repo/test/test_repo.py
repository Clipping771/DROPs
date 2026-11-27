import sqlite3, unittest
from repo import search_users

class TestRepo(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.conn.execute("CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT)")
        self.conn.executemany("INSERT INTO users (name) VALUES (?)", [("alice",), ("100%_real",), ("bob",)])
    def test_sqli_and_wildcards(self):
        self.assertEqual(search_users(self.conn, "' OR '1'='1"), [])
        self.assertEqual(search_users(self.conn, "100%_"), [(2, "100%_real")])
        with self.assertRaises(ValueError):
            search_users(self.conn, "a", "name; DROP TABLE users;--")
