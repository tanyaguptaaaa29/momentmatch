"""SQLite metadata and NumPy cosine-similarity vector store with multi-profile, duo matching, and TTL expiry."""

from __future__ import annotations

from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import hashlib
import hmac
from pathlib import Path
import re
import secrets
import shutil
import sqlite3
import threading
from typing import Iterator, Optional
import uuid
import numpy as np

from .config import SensitivityMode, SENSITIVITY_THRESHOLDS
from .models import MatchedPhoto, ProfileSummary, RecentScanSummary, ScanJobStatus, TopPickMode, UserSummary


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: datetime) -> str:
    return dt.isoformat()


def hash_password(password: str) -> str:
    """Hash a password with random salt using PBKDF2-HMAC-SHA256."""
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 120_000)
    return f"pbkdf2_sha256${salt}${dk.hex()}"


def verify_password(password: str, stored_hash: Optional[str]) -> bool:
    """Verify a plaintext password against a stored PBKDF2 hash."""
    if not stored_hash or "$" not in stored_hash:
        return False
    parts = stored_hash.split("$", 2)
    if len(parts) != 3 or parts[0] != "pbkdf2_sha256":
        return False
    _, salt, hex_digest = parts
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 120_000)
    return hmac.compare_digest(dk.hex(), hex_digest)


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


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
                    owner_id TEXT NOT NULL DEFAULT 'guest',
                    query_embedding BLOB,
                    error TEXT,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS saved_profiles (
                    profile_id TEXT PRIMARY KEY,
                    name TEXT NOT NULL DEFAULT 'Me',
                    owner_id TEXT NOT NULL DEFAULT 'guest',
                    embedding BLOB NOT NULL,
                    selfie_count INTEGER NOT NULL DEFAULT 1,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS users (
                    user_id TEXT PRIMARY KEY,
                    email TEXT NOT NULL UNIQUE,
                    name TEXT NOT NULL,
                    avatar_url TEXT,
                    auth_provider TEXT NOT NULL DEFAULT 'email',
                    password_hash TEXT,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS auth_sessions (
                    token_hash TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    expires_at TEXT NOT NULL,
                    FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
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
            self._ensure_column(conn, "jobs", "owner_id", "TEXT NOT NULL DEFAULT 'guest'")
            self._ensure_column(conn, "saved_profiles", "name", "TEXT NOT NULL DEFAULT 'Me'")
            self._ensure_column(conn, "saved_profiles", "owner_id", "TEXT NOT NULL DEFAULT 'guest'")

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
        owner_id: str = "guest",
    ) -> None:
        with self._conn() as conn:
            conn.execute(
                """
                INSERT INTO jobs
                (job_id, folder_id, status, message, total_photos, scanned_photos, indexed_faces, cached,
                 sensitivity, profile_id, partner_profile_id, owner_id, query_embedding, updated_at)
                VALUES (?, ?, ?, ?, 0, 0, 0, ?, ?, ?, ?, ?, ?, ?)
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
                    owner_id,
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

    def list_recent_jobs(self, limit: int = 5, owner_id: str = "guest") -> list[RecentScanSummary]:
        with self._conn() as conn:
            rows = conn.execute(
                """
                SELECT j.job_id, j.folder_id, j.total_photos, j.indexed_faces, j.sensitivity, j.updated_at
                FROM jobs j
                JOIN folders f ON f.folder_id = j.folder_id AND f.status = 'completed'
                WHERE j.status = 'completed' AND j.owner_id = ?
                ORDER BY j.updated_at DESC
                LIMIT ?
                """,
                (owner_id, limit),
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
        owner_id: str = "guest",
    ) -> ProfileSummary:
        now_iso = _iso(_utc_now())
        clean_name = name.strip() or "Me"
        self.profiles_dir.mkdir(parents=True, exist_ok=True)
        if preview_bytes:
            (self.profiles_dir / f"{profile_id}.jpg").write_bytes(preview_bytes)
        with self._conn() as conn:
            conn.execute(
                """
                INSERT OR REPLACE INTO saved_profiles (profile_id, name, owner_id, embedding, selfie_count, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (profile_id, clean_name, owner_id, embedding.astype(np.float32).tobytes(), selfie_count, now_iso),
            )
        return ProfileSummary(
            profile_id=profile_id,
            name=clean_name,
            preview_url=None,
            selfie_count=selfie_count,
            updated_at=now_iso,
        )

    def get_profile_row(self, profile_id: str, owner_id: Optional[str] = None) -> Optional[sqlite3.Row]:
        with self._conn() as conn:
            if owner_id is not None:
                return conn.execute(
                    "SELECT * FROM saved_profiles WHERE profile_id = ? AND owner_id = ?",
                    (profile_id, owner_id),
                ).fetchone()
            return conn.execute("SELECT * FROM saved_profiles WHERE profile_id = ?", (profile_id,)).fetchone()

    def get_saved_profile_row(self, owner_id: str = "guest") -> Optional[sqlite3.Row]:
        with self._conn() as conn:
            return conn.execute(
                "SELECT * FROM saved_profiles WHERE owner_id = ? ORDER BY updated_at DESC LIMIT 1",
                (owner_id,),
            ).fetchone()

    def list_profiles(self, base_url: str, owner_id: str = "guest") -> list[ProfileSummary]:
        with self._conn() as conn:
            rows = conn.execute(
                "SELECT profile_id, name, selfie_count, updated_at FROM saved_profiles WHERE owner_id = ? ORDER BY updated_at DESC",
                (owner_id,),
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

    def delete_profile(self, profile_id: str, owner_id: Optional[str] = None) -> None:
        with self._conn() as conn:
            if owner_id is not None:
                res = conn.execute(
                    "DELETE FROM saved_profiles WHERE profile_id = ? AND owner_id = ?",
                    (profile_id, owner_id),
                )
                if res.rowcount == 0:
                    return
            else:
                conn.execute("DELETE FROM saved_profiles WHERE profile_id = ?", (profile_id,))
        (self.profiles_dir / f"{profile_id}.jpg").unlink(missing_ok=True)
        if profile_id == "default":
            self.legacy_selfie_path.unlink(missing_ok=True)

    def clear_saved_profile(self, owner_id: str = "guest") -> None:
        with self._conn() as conn:
            rows = conn.execute(
                "SELECT profile_id FROM saved_profiles WHERE owner_id = ?",
                (owner_id,),
            ).fetchall()
            conn.execute("DELETE FROM saved_profiles WHERE owner_id = ?", (owner_id,))
        if owner_id == "guest":
            self.legacy_selfie_path.unlink(missing_ok=True)
        for r in rows:
            (self.profiles_dir / f"{r['profile_id']}.jpg").unlink(missing_ok=True)

    # ---------- User accounts & sessions ----------

    @staticmethod
    def _row_to_user(row: sqlite3.Row) -> UserSummary:
        return UserSummary(
            user_id=row["user_id"],
            email=row["email"],
            name=row["name"],
            avatar_url=row["avatar_url"],
            auth_provider=row["auth_provider"],
            created_at=row["created_at"],
        )

    def create_email_user(self, name: str, email: str, password: str) -> UserSummary:
        norm_email = email.strip().lower()
        clean_name = name.strip() or norm_email.split("@")[0]
        user_id = f"u_{uuid.uuid4().hex[:12]}"
        now_iso = _iso(_utc_now())
        pw_hash = hash_password(password)
        with self._conn() as conn:
            conn.execute(
                """
                INSERT INTO users (user_id, email, name, avatar_url, auth_provider, password_hash, created_at)
                VALUES (?, ?, ?, NULL, 'email', ?, ?)
                """,
                (user_id, norm_email, clean_name, pw_hash, now_iso),
            )
        return UserSummary(
            user_id=user_id,
            email=norm_email,
            name=clean_name,
            avatar_url=None,
            auth_provider="email",
            created_at=now_iso,
        )

    def get_user_by_email(self, email: str) -> Optional[sqlite3.Row]:
        with self._conn() as conn:
            return conn.execute(
                "SELECT * FROM users WHERE email = ?",
                (email.strip().lower(),),
            ).fetchone()

    def get_user_by_id(self, user_id: str) -> Optional[UserSummary]:
        with self._conn() as conn:
            row = conn.execute("SELECT * FROM users WHERE user_id = ?", (user_id,)).fetchone()
        return self._row_to_user(row) if row is not None else None

    def upsert_google_user(self, email: str, name: str, avatar_url: Optional[str] = None) -> UserSummary:
        norm_email = email.strip().lower()
        clean_name = name.strip() or norm_email.split("@")[0]
        now_iso = _iso(_utc_now())
        with self._conn() as conn:
            existing = conn.execute("SELECT * FROM users WHERE email = ?", (norm_email,)).fetchone()
            if existing is not None:
                user_id = existing["user_id"]
                conn.execute(
                    """
                    UPDATE users
                    SET name = COALESCE(NULLIF(?, ''), name),
                        avatar_url = COALESCE(?, avatar_url),
                        auth_provider = CASE WHEN password_hash IS NULL THEN 'google' ELSE auth_provider END
                    WHERE user_id = ?
                    """,
                    (clean_name, avatar_url, user_id),
                )
                updated = conn.execute("SELECT * FROM users WHERE user_id = ?", (user_id,)).fetchone()
                assert updated is not None
                return self._row_to_user(updated)

            user_id = f"u_{uuid.uuid4().hex[:12]}"
            conn.execute(
                """
                INSERT INTO users (user_id, email, name, avatar_url, auth_provider, password_hash, created_at)
                VALUES (?, ?, ?, ?, 'google', NULL, ?)
                """,
                (user_id, norm_email, clean_name, avatar_url, now_iso),
            )
            return UserSummary(
                user_id=user_id,
                email=norm_email,
                name=clean_name,
                avatar_url=avatar_url,
                auth_provider="google",
                created_at=now_iso,
            )

    def create_session(self, user_id: str, ttl_days: int = 30) -> str:
        raw_token = f"mm_{secrets.token_urlsafe(32)}"
        now = _utc_now()
        exp = now + timedelta(days=ttl_days)
        with self._conn() as conn:
            conn.execute("DELETE FROM auth_sessions WHERE expires_at <= ?", (_iso(now),))
            conn.execute(
                """
                INSERT INTO auth_sessions (token_hash, user_id, created_at, expires_at)
                VALUES (?, ?, ?, ?)
                """,
                (_hash_token(raw_token), user_id, _iso(now), _iso(exp)),
            )
        return raw_token

    def get_user_by_session_token(self, raw_token: str) -> Optional[UserSummary]:
        if not raw_token:
            return None
        now_iso = _iso(_utc_now())
        with self._conn() as conn:
            row = conn.execute(
                """
                SELECT u.*
                FROM auth_sessions s
                JOIN users u ON u.user_id = s.user_id
                WHERE s.token_hash = ? AND s.expires_at > ?
                """,
                (_hash_token(raw_token), now_iso),
            ).fetchone()
        return self._row_to_user(row) if row is not None else None

    def delete_session(self, raw_token: str) -> None:
        if not raw_token:
            return
        with self._conn() as conn:
            conn.execute("DELETE FROM auth_sessions WHERE token_hash = ?", (_hash_token(raw_token),))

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
                "SELECT file_id, name, folder_path, mime_type, thumbnail_url, local_path FROM photos WHERE folder_id = ? AND file_id = ?",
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

    @staticmethod
    def _burst_key(filename: str) -> tuple[str, Optional[int]]:
        """Split a camera filename like IMG_4102.jpg into ('img_', 4102) to spot burst duplicates."""
        stem = Path(filename).stem.lower()
        m = re.match(r"^(.*?)(\d+)$", stem)
        if not m:
            return stem, None
        return m.group(1), int(m.group(2))

    def pick_top_best(
        self,
        folder_id: str,
        query_embedding: np.ndarray,
        sensitivity: SensitivityMode,
        base_url: str,
        mode: TopPickMode = TopPickMode.ALL,
        limit: int = 10,
        partner_embedding: Optional[np.ndarray] = None,
    ) -> list[MatchedPhoto]:
        """Select the top N diverse, sharpest, least-repetitive photos across chapters."""
        candidates = self.search_matches(
            folder_id=folder_id,
            query_embedding=query_embedding,
            sensitivity=sensitivity,
            base_url=base_url,
            partner_embedding=partner_embedding,
        )
        if mode == TopPickMode.SOLO:
            candidates = [c for c in candidates if not c.is_group_photo]
        elif mode == TopPickMode.GROUP:
            candidates = [c for c in candidates if c.is_group_photo]
        if not candidates or limit <= 0:
            return []
        if len(candidates) <= limit:
            return candidates

        q = query_embedding.astype(np.float32)
        q_norm = float(np.linalg.norm(q))
        if q_norm > 0:
            q = q / q_norm

        with self._conn() as conn:
            emb_rows = conn.execute(
                "SELECT file_id, det_score, embedding FROM face_embeddings WHERE folder_id = ?",
                (folder_id,),
            ).fetchall()

        best_face_meta: dict[str, tuple[float, np.ndarray]] = {}
        for er in emb_rows:
            fid = er["file_id"]
            vec = np.frombuffer(er["embedding"], dtype=np.float32)
            det_s = float(er["det_score"])
            # Keep the face closest to the query person for burst comparison.
            sim_q = float(np.dot(vec, q)) if q_norm > 0 else det_s
            prev = best_face_meta.get(fid)
            if prev is None or sim_q > prev[0]:
                best_face_meta[fid] = (det_s, vec)

        base_scores: dict[str, float] = {}
        for c in candidates:
            det_s = best_face_meta.get(c.file_id, (0.75, None))[0]
            fav_bonus = 25.0 if c.is_favorite else 0.0
            res_bonus = 3.0 if (c.width and c.height and c.width * c.height >= 1_000_000) else 0.0
            framing_bonus = 4.0 if (mode == TopPickMode.ALL and 1 <= c.face_count <= 3) else 0.0
            base_scores[c.file_id] = c.similarity * 100.0 + det_s * 14.0 + fav_bonus + res_bonus + framing_bonus

        selected: list[MatchedPhoto] = []
        selected_ids: set[str] = set()
        selected_vecs: list[np.ndarray] = []
        selected_bursts: list[tuple[str, Optional[int]]] = []
        chapter_counts: dict[str, int] = {}

        pool = sorted(candidates, key=lambda c: base_scores[c.file_id], reverse=True)
        while len(selected) < limit and pool:
            best_item: Optional[MatchedPhoto] = None
            best_adj = -1e9
            for item in pool:
                if item.file_id in selected_ids:
                    continue
                chap = item.folder_path.split("/")[0] if item.folder_path.strip() else "Main Album"
                chap_n = chapter_counts.get(chap, 0)
                chap_bonus = 14.0 / (1 + chap_n * 2)

                burst_pen = 0.0
                bk = self._burst_key(item.name)
                if bk[1] is not None:
                    for p_prefix, p_num in selected_bursts:
                        if p_prefix == bk[0] and p_num is not None and abs(p_num - bk[1]) <= 3:
                            burst_pen = 22.0
                            break

                emb_pen = 0.0
                vec = best_face_meta.get(item.file_id, (0.0, None))[1]
                if vec is not None and selected_vecs:
                    max_dup = max(float(np.dot(vec, sv)) for sv in selected_vecs)
                    if max_dup > 0.88:
                        emb_pen = (max_dup - 0.85) * 180.0

                adj = base_scores[item.file_id] + chap_bonus - burst_pen - emb_pen
                if adj > best_adj:
                    best_adj = adj
                    best_item = item

            if best_item is None:
                break
            selected.append(best_item)
            selected_ids.add(best_item.file_id)
            chap = best_item.folder_path.split("/")[0] if best_item.folder_path.strip() else "Main Album"
            chapter_counts[chap] = chapter_counts.get(chap, 0) + 1
            selected_bursts.append(self._burst_key(best_item.name))
            vec = best_face_meta.get(best_item.file_id, (0.0, None))[1]
            if vec is not None:
                selected_vecs.append(vec)

        return selected

    def match_saved_profile(
        self,
        embedding: np.ndarray,
        sensitivity: SensitivityMode,
        owner_id: str = "guest",
    ) -> Optional[tuple[str, str]]:
        """Return (profile_id, name) if embedding matches any saved profile."""
        threshold = self.thresholds[sensitivity]
        q = embedding.astype(np.float32)
        norm = float(np.linalg.norm(q))
        if norm <= 0.0:
            return None
        q = q / norm

        with self._conn() as conn:
            rows = conn.execute(
                "SELECT profile_id, name, embedding FROM saved_profiles WHERE owner_id = ?",
                (owner_id,),
            ).fetchall()

        best_score = -1.0
        best_match: Optional[tuple[str, str]] = None
        for r in rows:
            vec = np.frombuffer(r["embedding"], dtype=np.float32)
            vn = float(np.linalg.norm(vec))
            if vn <= 0.0:
                continue
            sim = float(np.dot(vec / vn, q))
            if sim >= threshold and sim > best_score:
                best_score = sim
                best_match = (r["profile_id"], r["name"])
        return best_match

    def count_matches_for_embedding(
        self,
        folder_id: str,
        embedding: np.ndarray,
        sensitivity: SensitivityMode,
    ) -> int:
        """Count distinct photos in folder_id containing this face embedding."""
        threshold = self.thresholds[sensitivity]
        q = embedding.astype(np.float32)
        norm = float(np.linalg.norm(q))
        if norm <= 0.0:
            return 0
        q = q / norm

        with self._conn() as conn:
            rows = conn.execute(
                "SELECT file_id, embedding FROM face_embeddings WHERE folder_id = ?",
                (folder_id,),
            ).fetchall()
        if not rows:
            return 0

        mat = np.vstack([np.frombuffer(r["embedding"], dtype=np.float32) for r in rows])
        sims = mat @ q
        matched_files = {rows[i]["file_id"] for i in np.where(sims >= threshold)[0]}
        return len(matched_files)

    def discover_co_stars(
        self,
        folder_id: str,
        query_embedding: np.ndarray,
        sensitivity: SensitivityMode,
        max_group_photos: int = 80,
        max_people: int = 8,
    ) -> list[tuple[np.ndarray, str, int, int]]:
        """Cluster other faces appearing alongside the query user -> [(centroid, sample_file_id, together_cnt, total_cnt)]."""
        threshold = self.thresholds[sensitivity]
        q = query_embedding.astype(np.float32)
        qn = float(np.linalg.norm(q))
        if qn <= 0.0:
            return []
        q = q / qn

        with self._conn() as conn:
            rows = conn.execute(
                "SELECT file_id, det_score, embedding FROM face_embeddings WHERE folder_id = ?",
                (folder_id,),
            ).fetchall()
        if not rows:
            return []

        mat = np.vstack([np.frombuffer(r["embedding"], dtype=np.float32) for r in rows])
        sims_q = mat @ q
        user_files: dict[str, float] = {}
        for idx in np.where(sims_q >= threshold)[0]:
            fid = rows[idx]["file_id"]
            s = float(sims_q[idx])
            if s > user_files.get(fid, -1.0):
                user_files[fid] = s
        if not user_files:
            return []

        top_user_files = {
            fid
            for fid, _ in sorted(user_files.items(), key=lambda x: x[1], reverse=True)[:max_group_photos]
        }

        # Collect non-user face occurrences in the user's matched photos
        clusters: list[dict] = []
        cluster_thresh = max(0.46, threshold + 0.08)
        for idx, row in enumerate(rows):
            fid = row["file_id"]
            if fid not in top_user_files:
                continue
            if float(sims_q[idx]) >= threshold:
                continue
            det_s = float(row["det_score"])
            if det_s < 0.60:
                continue
            vec = mat[idx]

            matched_c = None
            best_c_sim = -1.0
            for cl in clusters:
                csim = float(np.dot(cl["centroid"], vec))
                if csim >= cluster_thresh and csim > best_c_sim:
                    best_c_sim = csim
                    matched_c = cl

            if matched_c is None:
                clusters.append(
                    {
                        "sum": vec.copy(),
                        "centroid": vec.copy(),
                        "files": {fid},
                        "best_det": det_s,
                        "sample_file_id": fid,
                    }
                )
            else:
                if fid not in matched_c["files"]:
                    matched_c["files"].add(fid)
                    matched_c["sum"] += vec
                    c = matched_c["sum"]
                    cn = float(np.linalg.norm(c))
                    if cn > 0:
                        matched_c["centroid"] = c / cn
                if det_s > matched_c["best_det"]:
                    matched_c["best_det"] = det_s
                    matched_c["sample_file_id"] = fid

        # Keep frequent co-stars (fallback to single occurrences if small test album)
        min_req = 2 if len(top_user_files) >= 4 else 1
        ranked = [c for c in clusters if len(c["files"]) >= min_req]
        if not ranked:
            ranked = clusters
        ranked.sort(key=lambda c: (len(c["files"]), c["best_det"]), reverse=True)

        results: list[tuple[np.ndarray, str, int, int]] = []
        for cl in ranked[:max_people]:
            cvec = cl["centroid"]
            all_sims = mat @ cvec
            total_files = {rows[i]["file_id"] for i in np.where(all_sims >= threshold)[0]}
            results.append((cvec, cl["sample_file_id"], len(cl["files"]), len(total_files)))
        return results
