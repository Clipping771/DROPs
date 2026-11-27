from decimal import Decimal
import unittest
from billing import calc_invoice

class TestBilling(unittest.TestCase):
    def test_decimal_half_up(self):
        self.assertEqual(calc_invoice([("10.005", 1)], "0"), Decimal("10.01"))
        self.assertEqual(calc_invoice([("19.99", 3)], "0.0825"), Decimal("64.92"))
