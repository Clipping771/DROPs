from decimal import Decimal
import unittest
from billing import calc_invoice

class TestHidden(unittest.TestCase):
    def test_float_inputs_converted_safely(self):
        self.assertEqual(calc_invoice([(0.1, 3)], 0), Decimal("0.30"))
