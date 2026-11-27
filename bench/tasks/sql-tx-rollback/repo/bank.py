def transfer(conn, from_id, to_id, amount):
    conn.execute("UPDATE accounts SET balance = balance - ? WHERE id = ?", (amount, from_id))
    conn.commit()
    bal = conn.execute("SELECT balance FROM accounts WHERE id = ?", (from_id,)).fetchone()[0]
    if bal < 0:
        raise ValueError("Insufficient funds")
    conn.execute("UPDATE accounts SET balance = balance + ? WHERE id = ?", (amount, to_id))
    conn.commit()
