from dataclasses import dataclass

@dataclass
class ServiceConfig:
    name: str
    headers: dict = None
    tags: list = None
    def __post_init__(self):
        if self.headers is None: self.headers = {"env": {"tier": "dev"}}
        if self.tags is None: self.tags = []
    def clone(self):
        return ServiceConfig(self.name, self.headers.copy(), self.tags.copy())
