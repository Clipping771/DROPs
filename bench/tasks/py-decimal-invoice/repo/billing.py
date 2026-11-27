def calc_invoice(lines, tax_rate):
    sub = sum(price * qty for price, qty in lines)
    return round(sub * (1 + tax_rate), 2)
