from datetime import datetime
from uuid import UUID, uuid4
from sqlalchemy import DateTime, ForeignKey, String, Text, Uuid, func
from sqlalchemy.orm import Mapped, mapped_column, relationship
from .db import Base
class User(Base):
    __tablename__="users"
    id:Mapped[int]=mapped_column(primary_key=True); email:Mapped[str]=mapped_column(String(255),unique=True,index=True); full_name:Mapped[str]=mapped_column(String(120)); password_hash:Mapped[str]=mapped_column(String(255)); role:Mapped[str]=mapped_column(String(30),default="member"); created_at:Mapped[datetime]=mapped_column(DateTime(timezone=True),server_default=func.now()); leads:Mapped[list["Lead"]]=relationship(back_populates="owner")
class Lead(Base):
    __tablename__="leads"
    id:Mapped[int]=mapped_column(primary_key=True); name:Mapped[str]=mapped_column(String(120),index=True); company:Mapped[str]=mapped_column(String(160),default=""); email:Mapped[str]=mapped_column(String(255),default=""); phone:Mapped[str]=mapped_column(String(40),default=""); source:Mapped[str]=mapped_column(String(60),default="Website"); status:Mapped[str]=mapped_column(String(30),default="New",index=True); follow_up:Mapped[str]=mapped_column(String(120),default="Not scheduled"); note:Mapped[str]=mapped_column(Text,default=""); owner_id:Mapped[int|None]=mapped_column(ForeignKey("users.id"),nullable=True); created_at:Mapped[datetime]=mapped_column(DateTime(timezone=True),server_default=func.now()); updated_at:Mapped[datetime]=mapped_column(DateTime(timezone=True),server_default=func.now(),onupdate=func.now()); owner:Mapped[User|None]=relationship(back_populates="leads")

class Recording(Base):
    __tablename__="recordings"
    id:Mapped[UUID]=mapped_column(Uuid,primary_key=True,default=uuid4); call_history_id:Mapped[UUID|None]=mapped_column(Uuid,nullable=True); lead_id:Mapped[UUID|None]=mapped_column(Uuid,nullable=True); direction:Mapped[str]=mapped_column(String(20)); status:Mapped[str]=mapped_column(String(20),default="processing"); object_key:Mapped[str|None]=mapped_column(String(500),unique=True); original_filename:Mapped[str|None]=mapped_column(String(255)); content_type:Mapped[str]=mapped_column(String(80),default="audio/mpeg"); format:Mapped[str]=mapped_column(String(10),default="mp3"); bitrate_kbps:Mapped[int]=mapped_column(default=32); sample_rate_hz:Mapped[int]=mapped_column(default=16000); channels:Mapped[int]=mapped_column(default=1); size_bytes:Mapped[int]=mapped_column(default=0); duration_seconds:Mapped[int]=mapped_column(default=0); checksum_sha256:Mapped[str|None]=mapped_column(String(64),unique=True); upload_attempts:Mapped[int]=mapped_column(default=0); last_error:Mapped[str|None]=mapped_column(Text); retention_approved_until:Mapped[datetime|None]=mapped_column(DateTime(timezone=True)); created_at:Mapped[datetime]=mapped_column(DateTime(timezone=True),server_default=func.now()); updated_at:Mapped[datetime]=mapped_column(DateTime(timezone=True),server_default=func.now(),onupdate=func.now())
