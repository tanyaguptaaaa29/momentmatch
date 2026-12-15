"""Pydantic schemas for scan jobs, multi-profile matching, favorites, and vector re-queries."""

from enum import Enum
from typing import Optional
from pydantic import BaseModel, Field
from .config import SensitivityMode


class ScanJobStatus(str, Enum):
    QUEUED = "queued"
    LISTING = "listing"
    SCANNING = "scanning"
    COMPLETED = "completed"
    FAILED = "failed"


class MatchedPhoto(BaseModel):
    file_id: str
    name: str
    folder_path: str = ""
    thumbnail_url: str
    download_url: str
    similarity: float = Field(ge=-1.0, le=1.0)
    confidence_pct: int = Field(ge=0, le=100)
    face_count: int = Field(ge=1)
    is_group_photo: bool
    is_favorite: bool = False
    is_saved: bool = False
    width: Optional[int] = None
    height: Optional[int] = None
    mime_type: str = "image/jpeg"


class ScanStatusResponse(BaseModel):
    job_id: str
    folder_id: str
    status: ScanJobStatus
    message: str = ""
    total_photos: int = 0
    scanned_photos: int = 0
    indexed_faces: int = 0
    cached: bool = False
    sensitivity: SensitivityMode = SensitivityMode.BALANCED
    profile_id: Optional[str] = None
    partner_profile_id: Optional[str] = None
    matches: list[MatchedPhoto] = Field(default_factory=list)
    solo_count: int = 0
    group_count: int = 0
    favorite_count: int = 0
    saved_count: int = 0
    expires_at: Optional[str] = None
    share_url: Optional[str] = None
    error: Optional[str] = None


class RequeryRequest(BaseModel):
    sensitivity: Optional[SensitivityMode] = None
    profile_id: Optional[str] = None
    partner_profile_id: Optional[str] = None
    clear_partner: bool = False


class PhotoMarkRequest(BaseModel):
    file_ids: list[str] = Field(min_length=1, max_length=5000)
    is_favorite: Optional[bool] = None
    is_saved: Optional[bool] = None


class ZipDownloadRequest(BaseModel):
    file_ids: list[str] = Field(min_length=1, max_length=5000)
    oauth_token: Optional[str] = None


class DriveExportRequest(BaseModel):
    file_ids: list[str] = Field(min_length=1, max_length=5000)
    oauth_token: str = Field(min_length=10)
    folder_name: str = "MomentMatch Photos"
    make_public: bool = True


class DriveExportStatus(BaseModel):
    export_id: str
    status: str  # "running" | "completed" | "failed"
    folder_id: str = ""
    folder_url: str = ""
    folder_name: str = ""
    total: int = 0
    copied: int = 0
    failed: int = 0
    message: str = ""
    error: Optional[str] = None


class RecentScanSummary(BaseModel):
    job_id: str
    folder_id: str
    total_photos: int
    indexed_faces: int
    sensitivity: SensitivityMode
    updated_at: str


class ProfileSummary(BaseModel):
    profile_id: str
    name: str
    preview_url: Optional[str] = None
    selfie_count: int = 1
    updated_at: str


class SavedSelfieInfo(BaseModel):
    has_saved: bool
    profile_id: Optional[str] = None
    name: Optional[str] = None
    preview_url: Optional[str] = None
    selfie_count: int = 0
    updated_at: Optional[str] = None
