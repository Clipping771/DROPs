import unittest
from pipeline import summarize_stream

class TestHidden(unittest.TestCase):
    def test_empty_generator(self):
        self.assertEqual(summarize_stream(i for i in []), {"total": 0, "count": 0})
