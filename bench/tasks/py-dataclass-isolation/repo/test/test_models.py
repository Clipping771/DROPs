import unittest
from models import ServiceConfig

class TestModels(unittest.TestCase):
    def test_deep_clone_isolation(self):
        a = ServiceConfig("api")
        b = a.clone()
        b.headers["env"]["tier"] = "prod"
        self.assertEqual(a.headers["env"]["tier"], "dev")
