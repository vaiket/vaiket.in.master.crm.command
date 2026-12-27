"""initial CRM schema"""
from alembic import op
import sqlalchemy as sa
revision="0001_initial"; down_revision=None; branch_labels=None; depends_on=None
def upgrade():
    op.create_table("users",sa.Column("id",sa.Integer,primary_key=True),sa.Column("email",sa.String(255),nullable=False),sa.Column("full_name",sa.String(120),nullable=False),sa.Column("password_hash",sa.String(255),nullable=False),sa.Column("role",sa.String(30),nullable=False),sa.Column("created_at",sa.DateTime(timezone=True),server_default=sa.func.now()),sa.UniqueConstraint("email")); op.create_index("ix_users_email","users",["email"])
    op.create_table("leads",sa.Column("id",sa.Integer,primary_key=True),sa.Column("name",sa.String(120),nullable=False),sa.Column("company",sa.String(160),nullable=False),sa.Column("email",sa.String(255),nullable=False),sa.Column("phone",sa.String(40),nullable=False),sa.Column("source",sa.String(60),nullable=False),sa.Column("status",sa.String(30),nullable=False),sa.Column("follow_up",sa.String(120),nullable=False),sa.Column("note",sa.Text,nullable=False),sa.Column("owner_id",sa.Integer,sa.ForeignKey("users.id")),sa.Column("created_at",sa.DateTime(timezone=True),server_default=sa.func.now()),sa.Column("updated_at",sa.DateTime(timezone=True),server_default=sa.func.now())); op.create_index("ix_leads_name","leads",["name"]); op.create_index("ix_leads_status","leads",["status"])
def downgrade():
    op.drop_table("leads"); op.drop_index("ix_users_email",table_name="users"); op.drop_table("users")
