"""SQLite metadata and NumPy cosine-similarity vector store with multi-profile, duo matching, and TTL expiry."""

from __future__ import annotations

from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
import shutil
import sqlite3
import threading
from typing import Iterator, Optional
import numpy as np

from .config import SensitivityMode, SENSITIVITY_THRESHOLDS
from .models import MatchedPhoto, ProfileSummary, RecentScanSummary, ScanJobStatus


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: datetime) -> str:
    return dt.isoformat()


class EventVectorStore:
    """Stores event photo metadata, per-face 512-d embeddings, named profiles, marks, and active scan jobs."""

    def __init__(
        self,
        db_path: Path,
        ttl_days: int = 7,
        thumbs_dir: Optional[Path] = None,
        thresholds: Optional[dict[SensitivityMode, float]] = None,
    ) -> None:
        self.db_path = db_path
        self.ttl_days = ttl_days
        self.thumbs_dir = thumbs_dir
        self.thresholds = thresholds or SENSITIVITY_THRESHOLDS
        self._lock = threading.RLock()
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.profiles_dir.mkdir(parents=True, exist_ok=True)
        if self.thumbs_dir is not None:
            self.thumbs_dir.mkdir(parents=True, exist_ok=True)
        self._init_schema()

    @property
    def profiles_dir(self) -> Path:
        return self.db_path.parent / "profiles"

    @property
    def legacy_selfie_path(self) -> Path:
        return self.db_path.parent / "saved_selfie.jpg"

    def profile_image_path(self, profile_id: str) -> Path:
        p = self.profiles_dir / f"{profile_id}.jpg"
        if p.is_file():
            return p
        if profile_id == "default" and self.legacy_selfie_path.is_file():
            return self.legacy_selfie_path
        return p

    @contextmanager
    def _conn(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            conn = sqlite3.connect(self.db_path, check_same_thread=False)
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.execute("PRAGMA foreign_keys=ON;")
            try:
                yield conn
                conn.commit()
            finally:
                conn.close()

    def _ensure_column(self, conn: sqlite3.Connection, table: str, col: str, col_def: str) -> None:
        cols = {row["name"] for row in conn.execute(f"PRAGMA table_info({table})").fetchall()}
        if col not in cols:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {col} {col_def}")

    def _init_schema(self) -> None:
        with self._conn() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS folders (
                    folder_id TEXT PRIMARY KEY,
                    status TEXT NOT NULL,
                    total_photos INTEGER NOT NULL DEFAULT 0,
                    indexed_faces INTEGER NOT NULL DEFAULT 0,
                    indexed_at TEXT,
                    expires_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS photos (
                    folder_id TEXT NOT NULL,
                    file_id TEXT NOT NULL,
                    name TEXT NOT NULL,
                    mime_type TEXT NOT NULL,
                    folder_path TEXT NOT NULL DEFAULT '',
                    thumbnail_url TEXT NOT NULL DEFAULT '',
                    local_path TEXT,
                    width INTEGER,
                    height INTEGER,
                    face_count INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY (folder_id, file_id),
                    FOREIGN KEY (folder_id) REFERENCES folders(folder_id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS face_embeddings (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    folder_id TEXT NOT NULL,
                    file_id TEXT NOT NULL,
                    det_score REAL NOT NULL,
                    embedding BLOB NOT NULL,
                    FOREIGN KEY (folder_id, file_id) REFERENCES photos(folder_id, file_id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_faces_folder ON face_embeddings(folder_id);

                CREATE TABLE IF NOT EXISTS jobs (
                    job_id TEXT PRIMARY KEY,
                    folder_id TEXT NOT NULL,
                    status TEXT NOT NULL,
                    message TEXT NOT NULL DEFAULT '',
                    total_photos INTEGER NOT NULL DEFAULT 0,
                    scanned_photos INTEGER NOT NULL DEFAULT 0,
                    indexed_faces INTEGER NOT NULL DEFAULT 0,
                    cached INTEGER NOT NULL DEFAULT 0,
                    sensitivity TEXT NOT NULL DEFAULT 'balanced',
                    profile_id TEXT,
                    partner_profile_id TEXT,
                    query_embedding BLOB,
                    error TEXT,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS saved_profiles (
                    profile_id TEXT PRIMARY KEY,
                    name TEXT NOT NULL DEFAULT 'Me',
                    embedding BLOB NOT NULL,
                    selfie_count INTEGER NOT NULL DEFAULT 1,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS photo_marks (
                    folder_id TEXT NOT NULL,
                    file_id TEXT NOT NULL,
                    is_favorite INTEGER NOT NULL DEFAULT 0,
                    is_saved INTEGER NOT NULL DEFAULT 0,
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY (folder_id, file_id),
                    FOREIGN KEY (folder_id) REFERENCES folders(folder_id) ON DELETE CASCADE
                );
                """
            )
            self._ensure_column(conn, "jobs", "profile_id", "TEXT")
            self._ensure_column(conn, "jobs", "partner_profile_id", "TEXT")
            self._ensure_column(conn, "saved_profiles", "name", "TEXT NOT NULL DEFAULT 'Me'")

    def _cleanup_folder_thumbs(self, folder_id: str) -> None:
        if self.thumbs_dir is not None:
            shutil.rmtree(self.thumbs_dir / folder_id, ignore_errors=True)

    def purge_expired_folders(self) -> int:
        now_iso = _iso(_utc_now())
        with self._conn() as conn:
            expired = conn.execute("SELECT folder_id FROM folders WHERE expires_at < ?", (now_iso,)).fetchall()
            for r in expired:
                self._cleanup_folder_thumbs(r["folder_id"])
            cur = conn.execute("DELETE FROM folders WHERE expires_at < ?", (now_iso,))
            return cur.rowcount

    def is_folder_cached(self, folder_id: str) -> Optional[sqlite3.Row]:
        self.purge_expired_folders()
        with self._conn() as conn:
            return conn.execute(
                "SELECT * FROM folders WHERE folder_id = ? AND status = 'completed'",
                (folder_id,),
            ).fetchone()

    def get_folder_expiry(self, folder_id: str) -> Optional[str]:
        with self._conn() as conn:
            row = conn.execute("SELECT expires_at FROM folders WHERE folder_id = ?", (folder_id,)).fetchone()
            return row["expires_at"] if row else None

    def reset_folder_index(self, folder_id: str, total_photos: int) -> None:
        now = _utc_now()
        exp = now + timedelta(days=self.ttl_days)
        self._cleanup_folder_thumbs(folder_id)
        with self._conn() as conn:
            conn.execute("DELETE FROM folders WHERE folder_id = ?", (folder_id,))
            conn.execute(
                """
                INSERT INTO folders (folder_id, status, total_photos, indexed_faces, indexed_at, expires_at)
                VALUES (?, 'indexing', ?, 0, ?, ?)
                """,
                (folder_id, total_photos, _iso(now), _iso(exp)),
            )

    def save_photo_faces(
        self,
        folder_id: str,
        file_id: str,
        name: str,
        mime_type: str,
        folder_path: str,
        thumbnail_url: str,
        local_path: Optional[str],
        width: Optional[int],
        height: Optional[int],
        faces: list[tuple[float, np.ndarray]],
    ) -> None:
        with self._conn() as conn:
            conn.execute(
                """
                INSERT OR REPLACE INTO photos
                (folder_id, file_id, name, mime_type, folder_path, thumbnail_url, local_path, width, height, face_count)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (folder_id, file_id, name, mime_type, folder_path, thumbnail_url, local_path, width, height, len(faces)),
            )
            if faces:
                conn.executemany(
                    "INSERT INTO face_embeddings (folder_id, file_id, det_score, embedding) VALUES (?, ?, ?, ?)",
                    [
                        (folder_id, file_id, float(score), emb.astype(np.float32).tobytes())
                        for score, emb in faces
                    ],
                )

    def mark_folder_completed(self, folder_id: str, indexed_faces: int) -> None:
        now = _utc_now()
        exp = now + timedelta(days=self.ttl_days)
        with self._conn() as conn:
            conn.execute(
                """
                UPDATE folders
                SET status = 'completed', indexed_faces = ?, indexed_at = ?, expires_at = ?
                WHERE folder_id = ?
                """,
                (indexed_faces, _iso(now), _iso(exp), folder_id),
            )

    def create_job(
        self,
        job_id: str,
        folder_id: str,
        sensitivity: SensitivityMode,
        query_embedding: np.ndarray,
        profile_id: Optional[str] = None,
        partner_profile_id: Optional[str] = None,
        cached: bool = False,
    ) -> None:
        with self._conn() as conn:
            conn.execute(
                """
                INSERT INTO jobs
                (job_id, folder_id, status, message, total_photos, scanned_photos, indexed_faces, cached,
                 sensitivity, profile_id, partner_profile_id, query_embedding, updated_at)
                VALUES (?, ?, ?, ?, 0, 0, 0, ?, ?, ?, ?, ?, ?)
                """,
                (
                    job_id,
                    folder_id,
                    ScanJobStatus.QUEUED.value,
                    "Preparing scan...",
                    int(cached),
                    sensitivity.value,
                    profile_id,
                    partner_profile_id,
                    query_embedding.astype(np.float32).tobytes(),
                    _iso(_utc_now()),
                ),
            )

    def update_job(
        self,
        job_id: str,
        *,
        status: Optional[ScanJobStatus] = None,
        message: Optional[str] = None,
        total_photos: Optional[int] = None,
        scanned_photos: Optional[int] = None,
        indexed_faces: Optional[int] = None,
        sensitivity: Optional[SensitivityMode] = None,
        profile_id: Optional[str] = None,
        partner_profile_id: Optional[str] = None,
        clear_partner: bool = False,
        query_embedding: Optional[np.ndarray] = None,
        error: Optional[str] = None,
    ) -> None:
        fields: list[str] = ["updated_at = ?"]
        values: list[object] = [_iso(_utc_now())]
        if status is not None:
            fields.append("status = ?")
            values.append(status.value)
        if message is not None:
            fields.append("message = ?")
            values.append(message)
        if total_photos is not None:
            fields.append("total_photos = ?")
            values.append(total_photos)
        if scanned_photos is not None:
            fields.append("scanned_photos = ?")
            values.append(scanned_photos)
        if indexed_faces is not None:
            fields.append("indexed_faces = ?")
            values.append(indexed_faces)
        if sensitivity is not None:
            fields.append("sensitivity = ?")
            values.append(sensitivity.value)
        if profile_id is not None:
            fields.append("profile_id = ?")
            values.append(profile_id)
        if clear_partner:
            fields.append("partner_profile_id = NULL")
        elif partner_profile_id is not None:
            fields.append("partner_profile_id = ?")
            values.append(partner_profile_id)
        if query_embedding is not None:
            fields.append("query_embedding = ?")
            values.append(query_embedding.astype(np.float32).tobytes())
        if error is not None:
            fields.append("error = ?")
            values.append(error)
        values.append(job_id)

        with self._conn() as conn:
            conn.execute(f"UPDATE jobs SET {', '.join(fields)} WHERE job_id = ?", values)

    def get_job(self, job_id: str) -> Optional[sqlite3.Row]:
        with self._conn() as conn:
            return conn.execute("SELECT * FROM jobs WHERE job_id = ?", (job_id,)).fetchone()

    def list_recent_jobs(self, limit: int = 5) -> list[RecentScanSummary]:
        with self._conn() as conn:
            rows = conn.execute(
                """
                SELECT j.job_id, j.folder_id, j.total_photos, j.indexed_faces, j.sensitivity, j.updated_at
                FROM jobs j
                JOIN folders f ON f.folder_id = j.folder_id AND f.status = 'completed'
                WHERE j.status = 'completed'
                ORDER BY j.updated_at DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        return [
            RecentScanSummary(
                job_id=r["job_id"],
                folder_id=r["folder_id"],
                total_photos=r["total_photos"],
                indexed_faces=r["indexed_faces"],
                sensitivity=SensitivityMode(r["sensitivity"]),
                updated_at=r["updated_at"],
            )
            for r in rows
        ]

    # ---------- Multi-profile storage ----------

    def save_profile(
        self,
        embedding: np.ndarray,
        selfie_count: int,
        preview_bytes: Optional[bytes],
        name: str = "Me",
        profile_id: str = "default",
    ) -> ProfileSummary:
        now_iso = _iso(_utc_now())
        clean_name = name.strip() or "Me"
        self.profiles_dir.mkdir(parents=True, exist_ok=True)
        if preview_bytes:
            (self.profiles_dir / f"{profile_id}.jpg").write_bytes(preview_bytes)
        with self._conn() as conn:
            conn.execute(
                """
                INSERT OR REPLACE INTO saved_profiles (profile_id, name, embedding, selfie_count, updated_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (profile_id, clean_name, embedding.astype(np.float32).tobytes(), selfie_count, now_iso),
            )
        return ProfileSummary(
            profile_id=profile_id,
            name=clean_name,
            preview_url=None,
            selfie_count=selfie_count,
            updated_at=now_iso,
        )

    def get_profile_row(self, profile_id: str) -> Optional[sqlite3.Row]:
        with self._conn() as conn:
            return conn.execute("SELECT * FROM saved_profiles WHERE profile_id = ?", (profile_id,)).fetchone()

    def get_saved_profile_row(self) -> Optional[sqlite3.Row]:
        with self._conn() as conn:
            return conn.execute(
                "SELECT * FROM saved_profiles ORDER BY updated_at DESC LIMIT 1"
            ).fetchone()

    def list_profiles(self, base_url: str) -> list[ProfileSummary]:
        with self._conn() as conn:
            rows = conn.execute(
                "SELECT profile_id, name, selfie_count, updated_at FROM saved_profiles ORDER BY updated_at DESC"
            ).fetchall()
        out: list[ProfileSummary] = []
        for r in rows:
            pid = r["profile_id"]
            has_img = self.profile_image_path(pid).is_file()
            out.append(
                ProfileSummary(
                    profile_id=pid,
                    name=r["name"],
                    preview_url=f"{base_url}/api/profiles/{pid}/image" if has_img else None,
                    selfie_count=r["selfie_count"],
                    updated_at=r["updated_at"],
                )
            )
        return out

    def delete_profile(self, profile_id: str) -> None:
        (self.profiles_dir / f"{profile_id}.jpg").unlink(missing_ok=True)
        if profile_id == "default":
            self.legacy_selfie_path.unlink(missing_ok=True)
        with self._conn() as conn:
            conn.execute("DELETE FROM saved_profiles WHERE profile_id = ?", (profile_id,))

    def clear_saved_profile(self) -> None:
        self.legacy_selfie_path.unlink(missing_ok=True)
        for p in self.profiles_dir.glob("*.jpg"):
            p.unlink(missing_ok=True)
        with self._conn() as conn:
            conn.execute("DELETE FROM saved_profiles")

    # ---------- Favorites & saved marks ----------

    def update_photo_marks(
        self,
        folder_id: str,
        file_ids: list[str],
        is_favorite: Optional[bool] = None,
        is_saved: Optional[bool] = None,
    ) -> None:
        now_iso = _iso(_utc_now())
        with self._conn() as conn:
            for fid in file_ids:
                existing = conn.execute(
                    "SELECT is_favorite, is_saved FROM photo_marks WHERE folder_id = ? AND file_id = ?",
                    (folder_id, fid),
                ).fetchone()
                fav = int(is_favorite) if is_favorite is not None else (int(existing["is_favorite"]) if existing else 0)
                sav = int(is_saved) if is_saved is not None else (int(existing["is_saved"]) if existing else 0)
                conn.execute(
                    """
                    INSERT OR REPLACE INTO photo_marks (folder_id, file_id, is_favorite, is_saved, updated_at)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (folder_id, fid, fav, sav, now_iso),
                )

    def get_photo_location(self, folder_id: str, file_id: str) -> Optional[sqlite3.Row]:
        with self._conn() as conn:
            return conn.execute(
                "SELECT file_id, name, mime_type, thumbnail_url, local_path FROM photos WHERE folder_id = ? AND file_id = ?",
                (folder_id, file_id),
            ).fetchone()

    def search_matches(
        self,
        folder_id: str,
        query_embedding: np.ndarray,
        sensitivity: SensitivityMode,
        base_url: str,
        partner_embedding: Optional[np.ndarray] = None,
    ) -> list[MatchedPhoto]:
        """Vectorized cosine-similarity match grouped by photo, optionally requiring a partner face too."""
        threshold = self.thresholds[sensitivity]
        q = query_embedding.astype(np.float32)
        norm = float(np.linalg.norm(q))
        if norm == 0.0:
            return []
        q = q / norm

        qp: Optional[np.ndarray] = None
        if partner_embedding is not None:
            p = partner_embedding.astype(np.float32)
            pnorm = float(np.linalg.norm(p))
            if pnorm > 0.0:
                qp = p / pnorm

        with self._conn() as conn:
            rows = conn.execute(
                """
                SELECT
                    f.file_id,
                    f.embedding,
                    p.name,
                    p.folder_path,
                    p.thumbnail_url,
                    p.width,
                    p.height,
                    p.mime_type,
                    p.face_count,
                    COALESCE(m.is_favorite, 0) AS is_favorite,
                    COALESCE(m.is_saved, 0) AS is_saved
                FROM face_embeddings f
                JOIN photos p ON p.folder_id = f.folder_id AND p.file_id = f.file_id
                LEFT JOIN photo_marks m ON m.folder_id = f.folder_id AND m.file_id = f.file_id
                WHERE f.folder_id = ?
                """,
                (folder_id,),
            ).fetchall()

        if not rows:
            return []

        mat = np.vstack([np.frombuffer(r["embedding"], dtype=np.float32) for r in rows])
        sims = mat @ q
        sims_p = (mat @ qp) if qp is not None else None

        by_file_indices: dict[str, list[int]] = {}
        for idx, row in enumerate(rows):
            by_file_indices.setdefault(row["file_id"], []).append(idx)

        scored: list[tuple[float, sqlite3.Row]] = []
        for fid, idxs in by_file_indices.items():
            if sims_p is None:
                best_idx = max(idxs, key=lambda i: float(sims[i]))
                best_sim = float(sims[best_idx])
                if best_sim >= threshold:
                    scored.append((best_sim, rows[best_idx]))
            else:
                # Duo filter: require primary and partner matches on two distinct faces in the photo.
                a_candidates = [i for i in idxs if float(sims[i]) >= threshold]
                b_candidates = [i for i in idxs if float(sims_p[i]) >= threshold]
                best_duo = -1.0
                for ia in a_candidates:
                    for ib in b_candidates:
                        if ia != ib:
                            pair_score = min(float(sims[ia]), float(sims_p[ib]))
                            if pair_score > best_duo:
                                best_duo = pair_score
                if best_duo >= threshold:
                    scored.append((best_duo, rows[idxs[0]]))

        matches: list[MatchedPhoto] = []
        for sim, row in sorted(scored, key=lambda x: x[0], reverse=True):
            fid = row["file_id"]
            face_count = max(1, int(row["face_count"]))
            conf = int(max(50, min(99, round(50 + (sim - 0.20) * 82))))
            thumb = f"{base_url}/api/photos/{folder_id}/{fid}/thumbnail"
            dl = f"{base_url}/api/photos/{folder_id}/{fid}/download"
            matches.append(
                MatchedPhoto(
                    file_id=fid,
                    name=row["name"],
                    folder_path=row["folder_path"],
                    thumbnail_url=thumb,
                    download_url=dl,
                    similarity=round(sim, 4),
                    confidence_pct=conf,
                    face_count=face_count,
                    is_group_photo=face_count >= 2,
                    is_favorite=bool(row["is_favorite"]),
                    is_saved=bool(row["is_saved"]),
                    width=row["width"],
                    height=row["height"],
                    mime_type=row["mime_type"],
                )
            )
        return matches
