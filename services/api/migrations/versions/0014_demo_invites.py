"""Demo project and invite links (contracts/p12.md §一.4, §二.4, §五): invites, demo_config (one row, id 1),
users.is_demo / users.invite_id, and the demo visitor account (no usable password)."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import ARRAY, UUID

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "invites",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("token", sa.Text, nullable=False, unique=True),
        sa.Column("note", sa.Text, nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("max_uses", sa.Integer, nullable=False),
        sa.Column("used_count", sa.Integer, nullable=False, server_default="0"),
        sa.Column("revoked_at", sa.DateTime(timezone=True)),
        sa.Column(
            "created_by",
            UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
    )
    op.add_column(
        "users",
        sa.Column("is_demo", sa.Boolean, nullable=False, server_default=sa.false()),
    )
    op.add_column(
        "users",
        sa.Column(
            "invite_id",
            UUID(as_uuid=True),
            sa.ForeignKey("invites.id", ondelete="SET NULL"),
        ),
    )
    op.create_table(
        "demo_config",
        sa.Column("id", sa.Integer, primary_key=True, autoincrement=False),
        sa.Column(
            "project_id",
            UUID(as_uuid=True),
            sa.ForeignKey("projects.id", ondelete="SET NULL"),
        ),
        sa.Column(
            "conversation_ids",
            ARRAY(UUID(as_uuid=True)),
            nullable=False,
            server_default="{}",
        ),
        sa.Column("signup_hint", sa.Text),
        sa.Column(
            "updated_by",
            UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.CheckConstraint("id = 1", name="ck_demo_config_single"),
    )
    op.execute("INSERT INTO demo_config (id) VALUES (1)")
    # "!" is no argon2 hash: password login for this account always fails
    op.execute(
        "INSERT INTO users (id, email, display_name, password_hash, is_demo)"
        " VALUES (gen_random_uuid(), 'demo@corpus.invalid', '示例访客', '!', true)"
    )


def downgrade():
    op.execute("DELETE FROM users WHERE is_demo")
    op.drop_table("demo_config")
    op.drop_column("users", "invite_id")
    op.drop_column("users", "is_demo")
    op.drop_table("invites")
