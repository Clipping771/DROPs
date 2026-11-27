import unittest
from pipeline import summarize_stream, build_thresholds

class TestPipeline(unittest.TestCase):
    def test_generator_and_closures(self):
        gen = (i for i in [10, 20, 30])
        self.assertEqual(summarize_stream(gen), {"total": 60, "count": 3})
        fns = build_thresholds([5, 50])
        self.assertEqual(fns[0](10), True)
        self.assertEqual(fns[1](10), False)
