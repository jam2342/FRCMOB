"""Drop match_events.

Official ingest wrote up to a row per robot per scoring kind here, copied from
team_match_findings, and nothing read them back except one dashboard chart, removed first.
It was a third of the database.

Revision ID: 20261231_0036
Revises: 20261115_0035
"""
from alembic import op
import sqlalchemy as sa

revision = "20261231_0036"
down_revision = "20261115_0035"
branch_labels = None
depends_on = None


def upgrade():
    op.drop_table("match_events")


def downgrade():
    # The table comes back empty; its rows were copies of team_match_findings.
    op.create_table(
        "match_events",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("analysis_run_id", sa.Integer(), sa.ForeignKey("analysis_runs.id"), nullable=False),
        sa.Column("match_key", sa.String(), sa.ForeignKey("matches.match_key"), nullable=False),
        sa.Column("event_key", sa.String(), sa.ForeignKey("events.event_key"), nullable=False),
        sa.Column("team_key", sa.String(), sa.ForeignKey("teams.team_key"), nullable=True),
        sa.Column("track_id", sa.Integer(), nullable=True),
        sa.Column("frame_index", sa.Integer(), nullable=True),
        sa.Column("time_sec", sa.Float(), nullable=False),
        sa.Column("event_type", sa.String(), nullable=False),
        sa.Column("confidence", sa.Float(), nullable=True),
        sa.Column("field_x", sa.Float(), nullable=True),
        sa.Column("field_y", sa.Float(), nullable=True),
        sa.Column("meta", sa.JSON(), nullable=False, server_default="{}"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    for column in ("analysis_run_id", "match_key", "event_key", "team_key", "track_id", "time_sec", "event_type", "created_at"):
        op.create_index(f"ix_match_events_{column}", "match_events", [column])
    op.create_index("ix_match_events_team_event_time", "match_events", ["team_key", "event_key", "time_sec", "id"])
    op.create_index("ix_match_events_team_run_time", "match_events", ["team_key", "analysis_run_id", "time_sec", "id"])
