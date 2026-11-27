def summarize_stream(items):
    total = sum(items)
    count = sum(1 for _ in items)
    return {"total": total, "count": count}

def build_thresholds(limits):
    return [lambda x: x >= lim for lim in limits]
