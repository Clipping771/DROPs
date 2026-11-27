import sqlite3, unittest
from bank import transfer

class TestHidden(unittest.TestCase):
    def test_rejects_non_positive_and_commits_valid(self):
        conn = sqlite3.connect(":memory:")
        conn.execute("CREATE TABLE accounts (id INTEGER PRIMARY KEY, balance INTEGER NOT NULL)")
        conn.executemany("INSERT INTO accounts VALUES (?, ?)", [(1, 100), (2, 50)])
        with self.assertRaises(ValueError):
            transfer(conn, 1, 2, -10)
        transfer(conn, 1, 2, 40)
        self.assertEqual(conn.execute("SELECT id, balance FROM accounts ORDER BY id").fetchall(), [(1, 60), (2, 90)])
