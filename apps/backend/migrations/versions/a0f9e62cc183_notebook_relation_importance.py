"""Store the model-rated teaching importance of Notebook relations."""

import sqlalchemy as sa
from alembic import op

revision = "a0f9e62cc183"
down_revision = "b6e1a9d420fc"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("notebook_relations", sa.Column("importance", sa.Integer(), nullable=True))


def downgrade() -> None:
    op.drop_column("notebook_relations", "importance")
