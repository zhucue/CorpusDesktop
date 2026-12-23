"""Desktop helper pairing and batches."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0023"
down_revision = "0022"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "helper_devices",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("token_hash", sa.Text(), nullable=True),
        sa.Column("helper_version", sa.Text(), nullable=False),
        sa.Column("windows", sa.Text(), nullable=False),
        sa.Column("antconc", postgresql.JSONB(), nullable=True),
        sa.Column("libraries", postgresql.JSONB(), server_default="[]", nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("token_hash"),
    )
    op.create_index(
        op.f("ix_helper_devices_user_id"), "helper_devices", ["user_id"], unique=False
    )
    op.create_table(
        "helper_batches",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("device_id", sa.UUID(), nullable=False),
        sa.Column("project_id", sa.UUID(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("state", sa.Text(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("clock_timestamp()"),
            nullable=False,
        ),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("pause", postgresql.JSONB(), nullable=True),
        sa.CheckConstraint(
            "state IN ('queued', 'running', 'paused', 'stopping', 'stopped', 'done')",
            name="ck_helper_batch_state",
        ),
        sa.ForeignKeyConstraint(
            ["device_id"], ["helper_devices.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(["project_id"], ["projects.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        op.f("ix_helper_batches_project_id"),
        "helper_batches",
        ["project_id"],
        unique=False,
    )
    op.create_index(
        "ix_helper_queue",
        "helper_batches",
        ["device_id", "state", "created_at"],
        unique=False,
    )
    op.create_table(
        "helper_pairs",
        sa.Column("device_code_hash", sa.Text(), nullable=False),
        sa.Column("pair_code", sa.Text(), nullable=False),
        sa.Column("ip", sa.Text(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("device_name", sa.Text(), nullable=False),
        sa.Column("helper_version", sa.Text(), nullable=False),
        sa.Column("windows", sa.Text(), nullable=False),
        sa.Column("device_id", sa.UUID(), nullable=True),
        sa.ForeignKeyConstraint(
            ["device_id"], ["helper_devices.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("device_code_hash"),
        sa.UniqueConstraint("pair_code"),
    )
    op.create_index(
        op.f("ix_helper_pairs_expires_at"), "helper_pairs", ["expires_at"], unique=False
    )
    op.create_table(
        "helper_items",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("batch_id", sa.UUID(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("recipe", postgresql.JSONB(), nullable=False),
        sa.Column("search", postgresql.JSONB(), nullable=True),
        sa.Column("state", sa.Text(), nullable=False),
        sa.Column("step", sa.Text(), nullable=True),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("failure", postgresql.JSONB(), nullable=True),
        sa.Column("claim", sa.Integer(), nullable=False),
        sa.Column("lease_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("released", sa.Boolean(), nullable=False),
        sa.Column("outcomes", postgresql.JSONB(), nullable=False),
        sa.Column("corpus_jobs", postgresql.JSONB(), nullable=False),
        sa.Column("success_claim", sa.Integer(), nullable=True),
        sa.Column("manifest", postgresql.JSONB(), nullable=True),
        sa.Column("check_id", sa.UUID(), nullable=True),
        sa.Column("check_error", sa.Text(), nullable=True),
        sa.CheckConstraint(
            "state IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')",
            name="ck_helper_item_state",
        ),
        sa.ForeignKeyConstraint(
            ["batch_id"], ["helper_batches.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["check_id"], ["antconc_checks.id"], ondelete="SET NULL"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("batch_id", "position"),
    )


def downgrade():
    op.drop_table("helper_items")
    op.drop_table("helper_pairs")
    op.drop_table("helper_batches")
    op.drop_table("helper_devices")
