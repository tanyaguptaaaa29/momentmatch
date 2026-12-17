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


class TopPickMode(str, Enum):
    ALL = "all"
    SOLO = "solo"
    GROUP = "group"


class TopPicksRequest(BaseModel):
    mode: TopPickMode = TopPickMode.ALL
    limit: int = Field(default=10, ge=1, le=100)


class NormalizedBox(BaseModel):
    x: float
    y: float
    w: float
    h: float


class DetectedFaceInfo(BaseModel):
    face_key: str
    bbox: NormalizedBox
    avatar_data_url: str
    is_current_user: bool = False
    matched_profile_id: Optional[str] = None
    matched_profile_name: Optional[str] = None
    match_count: int = 1


class PhotoFacesResponse(BaseModel):
    file_id: str
    img_width: int
    img_height: int
    faces: list[DetectedFaceInfo] = Field(default_factory=list)


class CoStarSummary(BaseModel):
    face_key: str
    avatar_data_url: str
    sample_file_id: str
    together_count: int
    total_count: int
    matched_profile_id: Optional[str] = None
    name: Optional[str] = None


class FocusPersonMode(str, Enum):
    PERSON_ALL = "person_all"
    TOGETHER = "together"


class FocusPersonRequest(BaseModel):
    face_key: str
    mode: FocusPersonMode = FocusPersonMode.PERSON_ALL
    name: Optional[str] = None
    save_profile: bool = True


class ReelTemplateId(str, Enum):
    BEAT_DROP = "beat_drop"
    CINEMATIC = "cinematic"
    SPEED_RAMP = "speed_ramp"
    POLAROID = "polaroid"


class ReelJobStatus(BaseModel):
    reel_id: str
    status: str  # "running" | "completed" | "failed"
    template: ReelTemplateId = ReelTemplateId.BEAT_DROP
    total: int = 0
    rendered: int = 0
    progress_pct: int = 0
    download_url: str = ""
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


class FocusPersonResponse(BaseModel):
    job: ScanStatusResponse
    profile: ProfileSummary


class AuthRegisterRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)
    email: str = Field(..., min_length=3, max_length=160)
    password: str = Field(..., min_length=6, max_length=128)


class AuthLoginRequest(BaseModel):
    email: str = Field(..., min_length=3, max_length=160)
    password: str = Field(..., min_length=1, max_length=128)


class GoogleAuthRequest(BaseModel):
    access_token: str = Field(..., min_length=10)


class UserSummary(BaseModel):
    user_id: str
    email: str
    name: str
    avatar_url: Optional[str] = None
    auth_provider: str = "email"
    created_at: str


class AuthResponse(BaseModel):
    token: str
    user: UserSummary
