"""Alembic environment shared by local SQLite and server PostgreSQL.

方言边界（ADR-0019）：

- SQLite：沿用既有行为——迁移期间关闭外键、迁移后做 ``foreign_key_check``、再打开外键。
  这是 batch 重建表时避免级联删除子表的必要步骤。
- PostgreSQL：不执行任何 PRAGMA；迁移事务由 Alembic 管理。
- 离线（``--sql``）：仅支持 PostgreSQL。SQLite 的历史 revision 使用 batch 重建表，
  必须连真库，因此显式拒绝而不是输出不可执行的 SQL。
"""

from alembic import context
from sqlalchemy import text

from app.core.config import settings
from app.db import models  # noqa: F401 - register all tables
from app.db.database import Base, engine


def _is_sqlite() -> bool:
    return engine.dialect.name == "sqlite"


def run_migrations_online() -> None:
    sqlite = _is_sqlite()
    with engine.connect() as connection:
        if sqlite:
            # SQLite batch replacement 表时不得级联删除子表。
            connection.execute(text("PRAGMA foreign_keys=OFF"))
            connection.commit()
        try:
            context.configure(
                connection=connection,
                target_metadata=Base.metadata,
                compare_type=True,
            )
            with context.begin_transaction():
                context.run_migrations()
            if sqlite and connection.execute(text("PRAGMA foreign_key_check")).fetchall():
                raise RuntimeError(
                    "Migration left invalid foreign keys; restore the pre-migration checkpoint"
                )
            connection.commit()
        finally:
            connection.rollback()
            if sqlite:
                connection.execute(text("PRAGMA foreign_keys=ON"))
                connection.commit()


def run_migrations_offline() -> None:
    if _is_sqlite():
        raise RuntimeError(
            "Offline migrations are not supported for the local SQLite database: "
            "batch table rebuilds require a live connection"
        )
    context.configure(
        url=settings.database_url,
        target_metadata=Base.metadata,
        literal_binds=True,
        compare_type=True,
        dialect_opts={"paramstyle": "named"},
    )
    with context.begin_transaction():
        context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
