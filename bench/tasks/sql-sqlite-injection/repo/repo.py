def search_users(conn, query, sort_col="name"):
    sql = f"SELECT id, name FROM users WHERE name LIKE '%{query}%' ORDER BY {sort_col}"
    return conn.execute(sql).fetchall()
