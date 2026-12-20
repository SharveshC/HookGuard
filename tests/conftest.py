import os

# Provide deterministic dummy DSNs so tests import cleanly in CI without a .env file.
os.environ.setdefault("DATABASE_URL", "postgresql+asyncpg://test:test@127.0.0.1:5433/hookguard_test")
os.environ.setdefault("REDIS_URL", "redis://:test@127.0.0.1:6379/0")
