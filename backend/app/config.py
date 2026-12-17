"""Configuration and accuracy presets for the Event Photo Finder backend."""

from enum import Enum
from pathlib import Path
from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_ROOT = Path(__file__).resolve().parent.parent


class SensitivityMode(str, Enum):
    STRICT = "strict"
    BALANCED = "balanced"
    BROAD = "broad"


# Calibrated cosine similarity thresholds for normalized 512-d ArcFace embeddings.
SENSITIVITY_THRESHOLDS: dict[SensitivityMode, float] = {
    SensitivityMode.STRICT: 0.45,
    SensitivityMode.BALANCED: 0.36,
    SensitivityMode.BROAD: 0.28,
}

# MobileFaceNet (w600k_mbf.onnx) scores unrelated faces ~0.04-0.05 higher than ResNet-50.
MBF_SENSITIVITY_THRESHOLDS: dict[SensitivityMode, float] = {
    SensitivityMode.STRICT: 0.48,
    SensitivityMode.BALANCED: 0.41,
    SensitivityMode.BROAD: 0.33,
}


def get_sensitivity_thresholds(rec_model: str) -> dict[SensitivityMode, float]:
    """Return threshold presets calibrated for the active ArcFace backbone."""
    if rec_model == "w600k_mbf.onnx":
        return MBF_SENSITIVITY_THRESHOLDS
    return SENSITIVITY_THRESHOLDS


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=str(BACKEND_ROOT / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    google_drive_api_key: str = ""
    google_oauth_client_id: str = ""
    data_dir: Path = BACKEND_ROOT / "data"
    web_dir: Path = BACKEND_ROOT / "web"
    index_ttl_days: int = 7
    max_scan_concurrency: int = 20
    max_cpu_concurrency: int = 0
    thumbnail_size: int = 640
    preview_thumb_max_px: int = 560
    min_det_score: float = 0.50
    min_face_px: int = 24
    det_size: int = 640
    eager_thumbnails: bool = True
    rec_model: str = "w600k_r50.onnx"
    ort_intra_threads: int = 2
    allow_local_folders: bool = True
    auth_secret: str = "momentmatch-dev-secret"

    @field_validator("data_dir", "web_dir", mode="after")
    @classmethod
    def _resolve_relative_dirs(cls, value: Path) -> Path:
        if not value.is_absolute():
            return (BACKEND_ROOT / value).resolve()
        return value

    @property
    def db_path(self) -> Path:
        return self.data_dir / "moments.db"

    @property
    def models_dir(self) -> Path:
        return self.data_dir / "models"

    @property
    def thumbs_dir(self) -> Path:
        return self.data_dir / "thumbs"


settings = Settings()
