import unittest
from models import ServiceConfig

class TestHidden(unittest.TestCase):
    def test_separate_instances(self):
        a = ServiceConfig("a"); b = ServiceConfig("b")
        a.tags.append("x")
        self.assertEqual(b.tags, [])
