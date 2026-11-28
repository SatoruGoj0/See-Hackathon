from pydantic import Field

from see_shared.config import BaseServiceSettings


class Settings(BaseServiceSettings):
    port: int = Field(default=8002, alias="PORT")
