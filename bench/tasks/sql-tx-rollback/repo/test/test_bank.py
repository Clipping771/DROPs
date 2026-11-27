import sqlite3, unittest
from bank import transfer

class TestBank(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.conn.execute("CREATE TABLE accounts (id INTEGER PRIMARY KEY, balance INTEGER NOT NULL)")
        self.conn.executemany("INSERT INTO accounts VALUES (?, ?)", [(1, 100), (2, 50)])
    def test_rollback_on_insufficient_or_missing(self):
        with self.assertRaises(ValueError):
            transfer(self.conn, 1, 2, 200)
        self.assertEqual(self.conn.execute("SELECT balance FROM accounts WHERE id=1").fetchone()[0], 100)
        with self.assertRaises(ValueError):
            transfer(self.conn, 1, 999, 25)
        self.assertEqual(self.conn.execute("SELECT balance FROM accounts WHERE id=1").fetchone()[0], 100)
