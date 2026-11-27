def top_spenders(conn):
    sql = """
    SELECT u.id, u.name, SUM(o.amount) AS total, ROW_NUMBER() OVER (ORDER BY SUM(o.amount) DESC) AS rnk
    FROM users u JOIN orders o ON o.user_id = u.id
    GROUP BY u.id, u.name
    """
    return conn.execute(sql).fetchall()
