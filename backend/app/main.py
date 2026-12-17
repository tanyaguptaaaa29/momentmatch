"""FastAPI application: Drive link scanning, live progress tracking, vector matching, and photo streaming."""

from __future__ import annotations

import asyncio
import base64
from contextlib import asynccontextmanager
import io
import json
import mimetypes
import os
from pathlib import Path
import tempfile
from typing import Optional
import uuid
import zipfile

from fastapi import BackgroundTasks, FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.background import BackgroundTask
import httpx
import numpy as np

from .config import SensitivityMode, get_sensitivity_thresholds, settings
from .drive_client import (
    DriveAccessError,
    copy_or_upload_to_drive_folder,
    create_drive_folder,
    extract_source_id,
    fetch_full_resolution_photo,
    fetch_photo_scan_bytes,
    list_folder_photos,
    resize_drive_thumbnail,
)
from .face_engine import FaceEngine, NoFaceFoundError, crop_face_avatar_jpeg, decode_image_rgb, make_jpeg_thumbnail
from .models import (
    AuthLoginRequest,
    AuthRegisterRequest,
    AuthResponse,
    CoStarSummary,
    DetectedFaceInfo,
    DriveExportRequest,
    DriveExportStatus,
    FocusPersonMode,
    FocusPersonRequest,
    FocusPersonResponse,
    GoogleAuthRequest,
    MatchedPhoto,
    NormalizedBox,
    PhotoFacesResponse,
    PhotoMarkRequest,
    ProfileSummary,
    RecentScanSummary,
    ReelJobStatus,
    ReelTemplateId,
    RequeryRequest,
    SavedSelfieInfo,
    ScanJobStatus,
    ScanStatusResponse,
    TopPicksRequest,
    UserSummary,
    ZipDownloadRequest,
)
from .reel_maker import ReelSlide, build_trending_reel_mp4
from .store import EventVectorStore, verify_password

mimetypes.add_type("font/ttf", ".ttf")

store = EventVectorStore(
    settings.db_path,
    ttl_days=settings.index_ttl_days,
    thumbs_dir=settings.thumbs_dir,
    thresholds=get_sensitivity_thresholds(settings.rec_model),
)
engine = FaceEngine(
    models_dir=settings.models_dir,
    min_det_score=settings.min_det_score,
    min_face_px=settings.min_face_px,
    rec_model=settings.rec_model,
    ort_intra_threads=settings.ort_intra_threads,
    det_size=settings.det_size,
)
_thumb_fetch_sem = asyncio.Semaphore(8)
_drive_exports: dict[str, DriveExportStatus] = {}
_reel_jobs: dict[str, ReelJobStatus] = {}
_reel_paths: dict[str, Path] = {}
_detected_faces_cache: dict[str, tuple[np.ndarray, Optional[bytes]]] = {}


@asynccontextmanager
async def lifespan(_app: FastAPI):
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    store.purge_expired_folders()
    if (
        not os.environ.get("PYTEST_CURRENT_TEST")
        and (settings.models_dir / "det_500m.onnx").is_file()
        and (settings.models_dir / settings.rec_model).is_file()
    ):
        asyncio.create_task(asyncio.to_thread(engine.warmup))
    yield


app = FastAPI(
    title="MomentMatch Event Photo Finder API",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _base_url(request: Request) -> str:
    url = str(request.base_url).rstrip("/")
    proto = request.headers.get("x-forwarded-proto", "").split(",")[0].strip().lower()
    if proto == "https" and url.startswith("http://"):
        url = "https://" + url[len("http://") :]
    return url


def _build_job_response(job_row, base_url: str) -> ScanStatusResponse:
    status = ScanJobStatus(job_row["status"])
    sensitivity = SensitivityMode(job_row["sensitivity"])
    folder_id = job_row["folder_id"]
    profile_id = job_row["profile_id"]
    partner_profile_id = job_row["partner_profile_id"]
    matches = []
    solo_count = 0
    group_count = 0
    favorite_count = 0
    saved_count = 0
    if status in (ScanJobStatus.SCANNING, ScanJobStatus.COMPLETED) and job_row["query_embedding"] is not None:
        q = np.frombuffer(job_row["query_embedding"], dtype=np.float32)
        partner_emb: Optional[np.ndarray] = None
        if partner_profile_id:
            partner_row = store.get_profile_row(partner_profile_id)
            if partner_row is not None:
                partner_emb = np.frombuffer(partner_row["embedding"], dtype=np.float32)
        matches = store.search_matches(
            folder_id,
            q,
            sensitivity,
            base_url,
            partner_embedding=partner_emb,
        )
        solo_count = sum(1 for m in matches if not m.is_group_photo)
        group_count = sum(1 for m in matches if m.is_group_photo)
        favorite_count = sum(1 for m in matches if m.is_favorite)
        saved_count = sum(1 for m in matches if m.is_saved)

    share_url = (
        None
        if folder_id.startswith("local_")
        else f"https://drive.google.com/drive/folders/{folder_id}"
    )

    return ScanStatusResponse(
        job_id=job_row["job_id"],
        folder_id=folder_id,
        status=status,
        message=job_row["message"],
        total_photos=job_row["total_photos"],
        scanned_photos=job_row["scanned_photos"],
        indexed_faces=job_row["indexed_faces"],
        cached=bool(job_row["cached"]),
        sensitivity=sensitivity,
        profile_id=profile_id,
        partner_profile_id=partner_profile_id,
        matches=matches,
        solo_count=solo_count,
        group_count=group_count,
        favorite_count=favorite_count,
        saved_count=saved_count,
        expires_at=store.get_folder_expiry(folder_id),
        share_url=share_url,
        error=job_row["error"],
    )


async def _run_scan_job(
    job_id: str,
    source_kind: str,
    source_value: str,
    folder_id: str,
    oauth_token: Optional[str],
) -> None:
    try:
        store.update_job(job_id, status=ScanJobStatus.LISTING, message="Reading Google Drive folder structure...")
        api_key = settings.google_drive_api_key or None
        resolved_id, photos = await list_folder_photos(
            source_kind=source_kind,
            source_value=source_value,
            api_key=api_key,
            oauth_token=oauth_token,
            thumbnail_size=settings.thumbnail_size,
        )
        if not photos:
            store.update_job(
                job_id,
                status=ScanJobStatus.FAILED,
                message="No photos found.",
                error="No image files were found inside this folder link.",
            )
            return

        total = len(photos)
        store.reset_folder_index(resolved_id, total_photos=total)
        store.update_job(
            job_id,
            status=ScanJobStatus.SCANNING,
            total_photos=total,
            scanned_photos=0,
            indexed_faces=0,
            message=f"Found {total} photos. Detecting faces...",
        )

        cpu_limit = (
            settings.max_cpu_concurrency
            if settings.max_cpu_concurrency > 0
            else max(2, min(4, os.cpu_count() or 2))
        )
        cpu_sem = asyncio.Semaphore(cpu_limit)
        folder_thumb_dir = (store.thumbs_dir or settings.thumbs_dir) / resolved_id
        folder_thumb_dir.mkdir(parents=True, exist_ok=True)
        scanned = 0
        total_faces = 0
        progress_lock = asyncio.Lock()

        photo_queue: asyncio.Queue = asyncio.Queue()
        for photo in photos:
            photo_queue.put_nowait(photo)

        limits = httpx.Limits(max_connections=settings.max_scan_concurrency + 4, max_keepalive_connections=10)
        async with httpx.AsyncClient(timeout=25.0, follow_redirects=True, limits=limits) as client:
            async def process_one(photo):
                nonlocal scanned, total_faces
                faces: list[tuple[float, np.ndarray]] = []
                try:
                    raw = await fetch_photo_scan_bytes(client, photo, api_key=api_key, oauth_token=oauth_token)
                    async with cpu_sem:
                        def _run_ai_and_thumb():
                            det = engine.detect_and_embed(raw)
                            if settings.eager_thumbnails:
                                thumb_bytes = make_jpeg_thumbnail(raw, max_px=settings.preview_thumb_max_px)
                                if thumb_bytes:
                                    (folder_thumb_dir / f"{photo.file_id}.jpg").write_bytes(thumb_bytes)
                            return det

                        detected = await asyncio.to_thread(_run_ai_and_thumb)
                    faces = [(score, emb) for score, emb, _ in detected]
                except Exception:
                    # Skip unreadable individual files so the full event batch still succeeds.
                    faces = []

                store.save_photo_faces(
                    folder_id=resolved_id,
                    file_id=photo.file_id,
                    name=photo.name,
                    mime_type=photo.mime_type,
                    folder_path=photo.folder_path,
                    thumbnail_url=photo.thumbnail_url,
                    local_path=photo.local_path,
                    width=photo.width,
                    height=photo.height,
                    faces=faces,
                )

                async with progress_lock:
                    scanned += 1
                    total_faces += len(faces)
                    if scanned % 2 == 0 or scanned == total:
                        store.update_job(
                            job_id,
                            scanned_photos=scanned,
                            indexed_faces=total_faces,
                            message=f"Scanned {scanned} / {total} photos ({total_faces} faces indexed)...",
                        )
                await asyncio.sleep(0.01)

            async def worker():
                while True:
                    try:
                        item = photo_queue.get_nowait()
                    except asyncio.QueueEmpty:
                        return
                    try:
                        await process_one(item)
                    finally:
                        photo_queue.task_done()

            worker_count = max(1, min(settings.max_scan_concurrency, total))
            await asyncio.gather(*(worker() for _ in range(worker_count)))

        store.mark_folder_completed(resolved_id, total_faces)
        store.update_job(
            job_id,
            status=ScanJobStatus.COMPLETED,
            scanned_photos=total,
            indexed_faces=total_faces,
            message="Scan complete!",
        )
    except DriveAccessError as exc:
        store.update_job(job_id, status=ScanJobStatus.FAILED, message="Drive access failed", error=str(exc))
    except Exception as exc:
        store.update_job(job_id, status=ScanJobStatus.FAILED, message="Scan failed", error=str(exc))


def _extract_bearer_token(request: Request) -> Optional[str]:
    auth = request.headers.get("authorization", "")
    if auth.lower().startswith("bearer "):
        tok = auth[7:].strip()
        return tok or None
    return None


def _current_owner_id(request: Request) -> str:
    token = _extract_bearer_token(request)
    if not token:
        return "guest"
    user = store.get_user_by_session_token(token)
    return user.user_id if user is not None else "guest"


def _resolve_profile_id(owner_id: str, requested_id: Optional[str], clean_name: str) -> str:
    if requested_id:
        if owner_id != "guest" and requested_id == "default":
            return f"p_{owner_id[:8]}_me"
        return requested_id
    if clean_name.lower() == "me":
        return "default" if owner_id == "guest" else f"p_{owner_id[:8]}_me"
    return f"p_{uuid.uuid4().hex[:8]}"


async def _fetch_google_userinfo(access_token: str) -> dict:
    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.get(
            "https://www.googleapis.com/oauth2/v3/userinfo",
            headers={"Authorization": f"Bearer {access_token}"},
        )
    if resp.status_code != 200:
        raise HTTPException(status_code=401, detail="Google sign-in expired or invalid. Please try again.")
    return resp.json()


@app.get("/health")
async def health():
    return {
        "status": "ok",
        "drive_api_key_configured": bool(settings.google_drive_api_key),
        "google_oauth_client_id": settings.google_oauth_client_id,
        "ttl_days": settings.index_ttl_days,
    }


@app.post("/api/auth/register", response_model=AuthResponse)
async def auth_register(body: AuthRegisterRequest):
    email = body.email.strip().lower()
    if "@" not in email or "." not in email.split("@", 1)[-1]:
        raise HTTPException(status_code=400, detail="Please enter a valid email address.")
    if not body.name.strip():
        raise HTTPException(status_code=400, detail="Please enter your full name.")
    if store.get_user_by_email(email) is not None:
        raise HTTPException(status_code=409, detail="An account with this email already exists. Please sign in.")
    user = store.create_email_user(body.name, email, body.password)
    token = store.create_session(user.user_id)
    return AuthResponse(token=token, user=user)


@app.post("/api/auth/login", response_model=AuthResponse)
async def auth_login(body: AuthLoginRequest):
    row = store.get_user_by_email(body.email)
    if row is None:
        raise HTTPException(status_code=401, detail="Invalid email or password.")
    if row["password_hash"] is None:
        raise HTTPException(status_code=401, detail="This account uses Google Sign-In. Tap Continue with Google.")
    if not verify_password(body.password, row["password_hash"]):
        raise HTTPException(status_code=401, detail="Invalid email or password.")
    user = store.get_user_by_id(row["user_id"])
    assert user is not None
    token = store.create_session(user.user_id)
    return AuthResponse(token=token, user=user)


@app.post("/api/auth/google", response_model=AuthResponse)
async def auth_google(body: GoogleAuthRequest):
    info = await _fetch_google_userinfo(body.access_token)
    email = str(info.get("email") or "").strip().lower()
    if not email:
        raise HTTPException(status_code=400, detail="Google account did not return an email address.")
    name = str(info.get("name") or email.split("@")[0]).strip()
    avatar_url = info.get("picture")
    user = store.upsert_google_user(email=email, name=name, avatar_url=avatar_url)
    token = store.create_session(user.user_id)
    return AuthResponse(token=token, user=user)


@app.get("/api/auth/me", response_model=UserSummary)
async def auth_me(request: Request):
    token = _extract_bearer_token(request)
    user = store.get_user_by_session_token(token) if token else None
    if user is None:
        raise HTTPException(status_code=401, detail="Not signed in.")
    return user


@app.post("/api/auth/logout")
async def auth_logout(request: Request):
    token = _extract_bearer_token(request)
    if token:
        store.delete_session(token)
    return {"logged_out": True}


@app.post("/api/scans", response_model=ScanStatusResponse)
async def create_scan(
    request: Request,
    background_tasks: BackgroundTasks,
    drive_url: str = Form(...),
    sensitivity: SensitivityMode = Form(SensitivityMode.BALANCED),
    oauth_token: Optional[str] = Form(None),
    use_saved_selfie: bool = Form(False),
    profile_id: Optional[str] = Form(None),
    profile_name: str = Form("Me"),
    partner_profile_id: Optional[str] = Form(None),
    selfies: list[UploadFile] = File(default=[]),
):
    try:
        source_kind, source_value = extract_source_id(drive_url, allow_local=settings.allow_local_folders)
    except DriveAccessError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    folder_id = source_value.split(":", 1)[0] if source_kind == "local" else source_value

    selfie_bytes: list[bytes] = []
    for upload in selfies[:3]:
        content = await upload.read()
        if content:
            selfie_bytes.append(content)

    owner_id = _current_owner_id(request)
    resolved_profile_id = _resolve_profile_id(owner_id, profile_id, profile_name.strip() or "Me") if (profile_id or selfie_bytes) else None
    if selfie_bytes:
        try:
            query_emb = await asyncio.to_thread(engine.encode_reference_selfies, selfie_bytes)
        except NoFaceFoundError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        preview = await asyncio.to_thread(make_jpeg_thumbnail, selfie_bytes[0], 320, 82)
        if not resolved_profile_id:
            resolved_profile_id = _resolve_profile_id(owner_id, None, profile_name.strip() or "Me")
        store.save_profile(
            query_emb,
            len(selfie_bytes),
            preview,
            name=profile_name,
            profile_id=resolved_profile_id,
            owner_id=owner_id,
        )
    else:
        saved = (
            store.get_profile_row(resolved_profile_id, owner_id=owner_id)
            if resolved_profile_id
            else store.get_saved_profile_row(owner_id=owner_id)
        )
        if saved is None or (not use_saved_selfie and not profile_id and saved["embedding"] is None):
            raise HTTPException(status_code=422, detail="Please upload at least one clear photo of your face.")
        query_emb = np.frombuffer(saved["embedding"], dtype=np.float32)
        resolved_profile_id = saved["profile_id"]

    cached_row = store.is_folder_cached(folder_id)
    job_id = uuid.uuid4().hex[:16]
    is_cached = cached_row is not None
    store.create_job(
        job_id,
        folder_id,
        sensitivity,
        query_emb,
        profile_id=resolved_profile_id,
        partner_profile_id=partner_profile_id,
        cached=is_cached,
        owner_id=owner_id,
    )

    if is_cached and cached_row is not None:
        store.update_job(
            job_id,
            status=ScanJobStatus.COMPLETED,
            total_photos=cached_row["total_photos"],
            scanned_photos=cached_row["total_photos"],
            indexed_faces=cached_row["indexed_faces"],
            message="Instant match from cached event index!",
        )
    else:
        background_tasks.add_task(_run_scan_job, job_id, source_kind, source_value, folder_id, oauth_token)

    job_row = store.get_job(job_id)
    assert job_row is not None
    return _build_job_response(job_row, _base_url(request))


@app.get("/api/profiles", response_model=list[ProfileSummary])
async def list_profiles(request: Request):
    return store.list_profiles(_base_url(request), owner_id=_current_owner_id(request))


@app.post("/api/profiles", response_model=ProfileSummary)
async def create_or_update_profile(
    request: Request,
    name: str = Form(...),
    profile_id: Optional[str] = Form(None),
    selfies: list[UploadFile] = File(...),
):
    selfie_bytes: list[bytes] = []
    for upload in selfies[:3]:
        content = await upload.read()
        if content:
            selfie_bytes.append(content)
    try:
        emb = await asyncio.to_thread(engine.encode_reference_selfies, selfie_bytes)
    except NoFaceFoundError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    preview = await asyncio.to_thread(make_jpeg_thumbnail, selfie_bytes[0], 320, 82)
    owner_id = _current_owner_id(request)
    clean_name = name.strip() or "Friend"
    pid = _resolve_profile_id(owner_id, profile_id, clean_name)
    summary = store.save_profile(emb, len(selfie_bytes), preview, name=clean_name, profile_id=pid, owner_id=owner_id)
    base = _base_url(request)
    summary.preview_url = f"{base}/api/profiles/{pid}/image" if store.profile_image_path(pid).is_file() else None
    return summary


@app.get("/api/profiles/{profile_id}/image")
async def get_profile_image(profile_id: str):
    path = store.profile_image_path(profile_id)
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Profile image not found.")
    return Response(
        content=path.read_bytes(),
        media_type="image/jpeg",
        headers={"Cache-Control": "no-store"},
    )


@app.delete("/api/profiles/{profile_id}")
async def remove_profile(profile_id: str, request: Request):
    store.delete_profile(profile_id, owner_id=_current_owner_id(request))
    return {"deleted": True, "profile_id": profile_id}


@app.get("/api/profile/selfie", response_model=SavedSelfieInfo)
async def get_saved_selfie(request: Request):
    row = store.get_saved_profile_row(owner_id=_current_owner_id(request))
    if row is None:
        return SavedSelfieInfo(has_saved=False)
    base = _base_url(request)
    pid = row["profile_id"]
    preview_url = f"{base}/api/profiles/{pid}/image" if store.profile_image_path(pid).is_file() else None
    return SavedSelfieInfo(
        has_saved=True,
        profile_id=pid,
        name=row["name"],
        preview_url=preview_url,
        selfie_count=row["selfie_count"],
        updated_at=row["updated_at"],
    )


@app.get("/api/profile/selfie/image")
async def get_saved_selfie_image(request: Request):
    row = store.get_saved_profile_row(owner_id=_current_owner_id(request))
    if row is None:
        raise HTTPException(status_code=404, detail="No saved selfie found.")
    path = store.profile_image_path(row["profile_id"])
    if not path.is_file():
        raise HTTPException(status_code=404, detail="No saved selfie found.")
    return Response(
        content=path.read_bytes(),
        media_type="image/jpeg",
        headers={"Cache-Control": "no-store"},
    )


@app.delete("/api/profile/selfie", response_model=SavedSelfieInfo)
async def delete_saved_selfie(request: Request):
    store.clear_saved_profile(owner_id=_current_owner_id(request))
    return SavedSelfieInfo(has_saved=False)


@app.get("/api/scans", response_model=list[RecentScanSummary])
async def list_recent_scans(request: Request, limit: int = Query(5, ge=1, le=20)):
    return store.list_recent_jobs(limit=limit, owner_id=_current_owner_id(request))


@app.get("/api/scans/{job_id}", response_model=ScanStatusResponse)
async def get_scan_status(job_id: str, request: Request):
    job_row = store.get_job(job_id)
    if job_row is None:
        raise HTTPException(status_code=404, detail="Scan job not found.")
    return _build_job_response(job_row, _base_url(request))


@app.post("/api/scans/{job_id}/requery", response_model=ScanStatusResponse)
async def requery_scan(job_id: str, body: RequeryRequest, request: Request):
    job_row = store.get_job(job_id)
    if job_row is None:
        raise HTTPException(status_code=404, detail="Scan job not found.")

    new_emb: Optional[np.ndarray] = None
    if body.profile_id:
        prow = store.get_profile_row(body.profile_id)
        if prow is None:
            raise HTTPException(status_code=404, detail="Selected profile not found.")
        new_emb = np.frombuffer(prow["embedding"], dtype=np.float32)

    store.update_job(
        job_id,
        sensitivity=body.sensitivity,
        profile_id=body.profile_id,
        partner_profile_id=body.partner_profile_id,
        clear_partner=body.clear_partner,
        query_embedding=new_emb,
    )
    updated = store.get_job(job_id)
    assert updated is not None
    return _build_job_response(updated, _base_url(request))


@app.post("/api/scans/{job_id}/top-picks", response_model=list[MatchedPhoto])
async def get_top_picks(job_id: str, body: TopPicksRequest, request: Request):
    """Select the top N cleanest, non-burst, chapter-diverse photos for this scan."""
    job_row = store.get_job(job_id)
    if job_row is None:
        raise HTTPException(status_code=404, detail="Scan job not found.")
    if job_row["query_embedding"] is None:
        return []

    q = np.frombuffer(job_row["query_embedding"], dtype=np.float32)
    partner_emb: Optional[np.ndarray] = None
    if job_row["partner_profile_id"]:
        prow = store.get_profile_row(job_row["partner_profile_id"])
        if prow is not None:
            partner_emb = np.frombuffer(prow["embedding"], dtype=np.float32)

    return store.pick_top_best(
        folder_id=job_row["folder_id"],
        query_embedding=q,
        sensitivity=SensitivityMode(job_row["sensitivity"]),
        base_url=_base_url(request),
        mode=body.mode,
        limit=body.limit,
        partner_embedding=partner_emb,
    )


def _bytes_to_data_url(raw: Optional[bytes]) -> str:
    if not raw:
        return ""
    return f"data:image/jpeg;base64,{base64.b64encode(raw).decode('ascii')}"


async def _load_photo_bytes_for_faces(
    folder_id: str,
    file_id: str,
    oauth_token: Optional[str] = None,
) -> Optional[bytes]:
    cache_path = _thumb_cache_path(folder_id, file_id)
    if cache_path.is_file():
        return cache_path.read_bytes()
    row = store.get_photo_location(folder_id, file_id)
    if row is None:
        return None
    local_path = row["local_path"]
    if local_path and Path(local_path).is_file():
        return Path(local_path).read_bytes()
    drive_thumb = row["thumbnail_url"]
    if drive_thumb:
        url = resize_drive_thumbnail(drive_thumb, settings.preview_thumb_max_px)
        headers = {"Authorization": f"Bearer {oauth_token}"} if oauth_token else {}
        try:
            async with httpx.AsyncClient(timeout=20.0, follow_redirects=True) as client:
                resp = await client.get(url, headers=headers)
                if resp.status_code == 200 and resp.content:
                    return resp.content
        except httpx.HTTPError:
            pass
    try:
        raw, _ = await fetch_full_resolution_photo(
            file_id=file_id,
            local_path=local_path,
            api_key=settings.google_drive_api_key or None,
            oauth_token=oauth_token,
        )
        return raw
    except DriveAccessError:
        return None


@app.get("/api/scans/{job_id}/photos/{file_id}/faces", response_model=PhotoFacesResponse)
async def detect_photo_faces(
    job_id: str,
    file_id: str,
    oauth_token: Optional[str] = Query(None),
):
    """Detect all clickable faces in a photo, match against user/saved profiles, and return face avatars + boxes."""
    job_row = store.get_job(job_id)
    if job_row is None:
        raise HTTPException(status_code=404, detail="Scan job not found.")
    folder_id = job_row["folder_id"]
    sensitivity = SensitivityMode(job_row["sensitivity"])
    threshold = store.thresholds[sensitivity]

    raw = await _load_photo_bytes_for_faces(folder_id, file_id, oauth_token)
    if not raw:
        return PhotoFacesResponse(file_id=file_id, img_width=1, img_height=1, faces=[])

    rgb = await asyncio.to_thread(decode_image_rgb, raw)
    if rgb is None:
        return PhotoFacesResponse(file_id=file_id, img_width=1, img_height=1, faces=[])
    ih, iw = rgb.shape[:2]
    detected = await asyncio.to_thread(engine.detect_and_embed, raw)

    q: Optional[np.ndarray] = None
    if job_row["query_embedding"] is not None:
        qv = np.frombuffer(job_row["query_embedding"], dtype=np.float32)
        qn = float(np.linalg.norm(qv))
        if qn > 0:
            q = qv / qn

    faces_out: list[DetectedFaceInfo] = []
    for idx, (_score, emb, bbox) in enumerate(detected):
        x1, y1, x2, y2 = bbox
        cx1, cy1 = max(0, x1), max(0, y1)
        cx2, cy2 = min(iw, x2), min(ih, y2)
        if cx2 <= cx1 or cy2 <= cy1:
            continue

        is_user = bool(q is not None and float(np.dot(emb, q)) >= threshold)
        job_owner = job_row["owner_id"] if "owner_id" in job_row.keys() else "guest"
        prof_match = store.match_saved_profile(emb, sensitivity, owner_id=job_owner)
        avatar_bytes = await asyncio.to_thread(crop_face_avatar_jpeg, raw, (cx1, cy1, cx2, cy2), 112)
        match_cnt = store.count_matches_for_embedding(folder_id, emb, sensitivity)

        face_key = f"f_{uuid.uuid4().hex[:12]}"
        if len(_detected_faces_cache) > 500:
            _detected_faces_cache.clear()
        _detected_faces_cache[face_key] = (emb.astype(np.float32), avatar_bytes)

        faces_out.append(
            DetectedFaceInfo(
                face_key=face_key,
                bbox=NormalizedBox(
                    x=round(cx1 / float(iw), 4),
                    y=round(cy1 / float(ih), 4),
                    w=round((cx2 - cx1) / float(iw), 4),
                    h=round((cy2 - cy1) / float(ih), 4),
                ),
                avatar_data_url=_bytes_to_data_url(avatar_bytes),
                is_current_user=is_user,
                matched_profile_id=prof_match[0] if prof_match else None,
                matched_profile_name=prof_match[1] if prof_match else None,
                match_count=max(1, match_cnt),
            )
        )

    return PhotoFacesResponse(file_id=file_id, img_width=iw, img_height=ih, faces=faces_out)


@app.get("/api/scans/{job_id}/co-stars", response_model=list[CoStarSummary])
async def list_scan_co_stars(
    job_id: str,
    oauth_token: Optional[str] = Query(None),
):
    """Discover frequent people appearing with the user in this album for 1-tap switching."""
    job_row = store.get_job(job_id)
    if job_row is None:
        raise HTTPException(status_code=404, detail="Scan job not found.")
    if job_row["query_embedding"] is None:
        return []

    folder_id = job_row["folder_id"]
    sensitivity = SensitivityMode(job_row["sensitivity"])
    q = np.frombuffer(job_row["query_embedding"], dtype=np.float32)

    clusters = store.discover_co_stars(folder_id, q, sensitivity, max_group_photos=80, max_people=8)
    out: list[CoStarSummary] = []

    for cvec, sample_fid, together_cnt, total_cnt in clusters:
        avatar_bytes: Optional[bytes] = None
        raw = await _load_photo_bytes_for_faces(folder_id, sample_fid, oauth_token)
        if raw:
            dets = await asyncio.to_thread(engine.detect_and_embed, raw)
            if dets:
                best_det = max(dets, key=lambda d: float(np.dot(d[1], cvec)))
                avatar_bytes = await asyncio.to_thread(crop_face_avatar_jpeg, raw, best_det[2], 112)

        job_owner = job_row["owner_id"] if "owner_id" in job_row.keys() else "guest"
        prof_match = store.match_saved_profile(cvec, sensitivity, owner_id=job_owner)
        face_key = f"cs_{uuid.uuid4().hex[:12]}"
        if len(_detected_faces_cache) > 500:
            _detected_faces_cache.clear()
        _detected_faces_cache[face_key] = (cvec.astype(np.float32), avatar_bytes)

        out.append(
            CoStarSummary(
                face_key=face_key,
                avatar_data_url=_bytes_to_data_url(avatar_bytes),
                sample_file_id=sample_fid,
                together_count=together_cnt,
                total_count=max(together_cnt, total_cnt),
                matched_profile_id=prof_match[0] if prof_match else None,
                name=prof_match[1] if prof_match else None,
            )
        )
    return out


@app.post("/api/scans/{job_id}/focus-person", response_model=FocusPersonResponse)
async def focus_on_detected_person(job_id: str, body: FocusPersonRequest, request: Request):
    """Switch the active gallery to all photos of a tapped face or photos together with them."""
    job_row = store.get_job(job_id)
    if job_row is None:
        raise HTTPException(status_code=404, detail="Scan job not found.")

    cached = _detected_faces_cache.get(body.face_key)
    if cached is None:
        raise HTTPException(status_code=404, detail="Face selection expired; please tap the face again.")
    face_emb, avatar_bytes = cached

    sensitivity = SensitivityMode(job_row["sensitivity"])
    job_owner = job_row["owner_id"] if "owner_id" in job_row.keys() else "guest"
    existing_match = store.match_saved_profile(face_emb, sensitivity, owner_id=job_owner)

    base = _base_url(request)
    if existing_match and not (body.name and body.name.strip()):
        pid, pname = existing_match
        prow = store.get_profile_row(pid)
        profile_summary = ProfileSummary(
            profile_id=pid,
            name=pname,
            preview_url=f"{base}/api/profiles/{pid}/image" if store.profile_image_path(pid).is_file() else None,
            selfie_count=prow["selfie_count"] if prow else 1,
            updated_at=prow["updated_at"] if prow else "",
        )
    else:
        existing_profiles = store.list_profiles(base, owner_id=job_owner)
        clean_name = (body.name or "").strip() or (
            existing_match[1] if existing_match else f"Person {len(existing_profiles) + 1}"
        )
        pid = existing_match[0] if existing_match else f"p_{uuid.uuid4().hex[:8]}"
        profile_summary = store.save_profile(
            embedding=face_emb,
            selfie_count=1,
            preview_bytes=avatar_bytes,
            name=clean_name,
            profile_id=pid,
            owner_id=job_owner,
        )
        if store.profile_image_path(pid).is_file():
            profile_summary.preview_url = f"{base}/api/profiles/{pid}/image"

    if body.mode == FocusPersonMode.TOGETHER:
        store.update_job(
            job_id,
            partner_profile_id=profile_summary.profile_id,
        )
    else:
        store.update_job(
            job_id,
            profile_id=profile_summary.profile_id,
            clear_partner=True,
            query_embedding=face_emb,
        )

    updated = store.get_job(job_id)
    assert updated is not None
    return FocusPersonResponse(job=_build_job_response(updated, base), profile=profile_summary)


@app.post("/api/folders/{folder_id}/marks")
async def update_folder_marks(folder_id: str, body: PhotoMarkRequest):
    store.update_photo_marks(
        folder_id=folder_id,
        file_ids=body.file_ids,
        is_favorite=body.is_favorite,
        is_saved=body.is_saved,
    )
    return {"updated": len(body.file_ids)}


def _thumb_cache_path(folder_id: str, file_id: str) -> Path:
    base_dir = store.thumbs_dir or settings.thumbs_dir
    return base_dir / folder_id / f"{file_id}.jpg"


@app.get("/api/photos/{folder_id}/{file_id}/thumbnail")
async def get_photo_thumbnail(
    folder_id: str,
    file_id: str,
    oauth_token: Optional[str] = Query(None),
):
    row = store.get_photo_location(folder_id, file_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Photo not found.")

    cache_headers = {"Cache-Control": "public, max-age=604800"}
    cache_path = _thumb_cache_path(folder_id, file_id)
    if cache_path.is_file():
        return Response(content=cache_path.read_bytes(), media_type="image/jpeg", headers=cache_headers)

    raw: Optional[bytes] = None
    mime = row["mime_type"] or "image/jpeg"
    async with _thumb_fetch_sem:
        # Re-check in case a concurrent request already cached it.
        if cache_path.is_file():
            return Response(content=cache_path.read_bytes(), media_type="image/jpeg", headers=cache_headers)

        drive_thumb = row["thumbnail_url"]
        if drive_thumb and not row["local_path"]:
            small_thumb = resize_drive_thumbnail(drive_thumb, settings.preview_thumb_max_px)
            req_headers = {"Authorization": f"Bearer {oauth_token}"} if oauth_token else {}
            try:
                async with httpx.AsyncClient(timeout=20.0, follow_redirects=True) as client:
                    delay = 0.5
                    for attempt in range(3):
                        resp = await client.get(small_thumb, headers=req_headers)
                        if resp.status_code == 200 and resp.content:
                            raw = resp.content
                            break
                        if resp.status_code in (429, 503) and attempt < 2:
                            await asyncio.sleep(delay)
                            delay *= 2.0
                            continue
                        break
            except httpx.HTTPError:
                raw = None

        if raw is None:
            try:
                raw, mime = await fetch_full_resolution_photo(
                    file_id=file_id,
                    local_path=row["local_path"],
                    api_key=settings.google_drive_api_key or None,
                    oauth_token=oauth_token,
                )
            except DriveAccessError as exc:
                raise HTTPException(status_code=502, detail=str(exc)) from exc

        thumb_bytes = await asyncio.to_thread(make_jpeg_thumbnail, raw, settings.preview_thumb_max_px)
        out_bytes = thumb_bytes or raw
        if thumb_bytes:
            cache_path.parent.mkdir(parents=True, exist_ok=True)
            cache_path.write_bytes(thumb_bytes)
            mime = "image/jpeg"
        return Response(content=out_bytes, media_type=mime, headers=cache_headers)


@app.post("/api/photos/{folder_id}/zip")
async def download_selected_zip(folder_id: str, body: ZipDownloadRequest):
    """Bundle multiple matched full-resolution photos into a single streamed ZIP download."""
    sem = asyncio.Semaphore(4)
    api_key = settings.google_drive_api_key or None

    with tempfile.NamedTemporaryFile(suffix=".zip", delete=False) as tmp:
        tmp_path = tmp.name

    seen_names: dict[str, int] = {}
    saved_ids: list[str] = []
    zip_lock = asyncio.Lock()

    try:
        limits = httpx.Limits(max_connections=8, max_keepalive_connections=4)
        async with httpx.AsyncClient(timeout=60.0, follow_redirects=True, limits=limits) as client:
            with zipfile.ZipFile(tmp_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
                async def fetch_and_write(fid: str) -> None:
                    row = store.get_photo_location(folder_id, fid)
                    if row is None:
                        return
                    async with sem:
                        try:
                            raw, _ = await fetch_full_resolution_photo(
                                file_id=fid,
                                local_path=row["local_path"],
                                api_key=api_key,
                                oauth_token=body.oauth_token,
                                client=client,
                            )
                        except DriveAccessError:
                            return
                    async with zip_lock:
                        orig_name = row["name"]
                        count = seen_names.get(orig_name, 0)
                        seen_names[orig_name] = count + 1
                        if count == 0:
                            arcname = orig_name
                        else:
                            stem, dot, ext = orig_name.rpartition(".")
                            arcname = f"{stem}_{count}.{ext}" if dot else f"{orig_name}_{count}"
                        zf.writestr(arcname, raw)
                        saved_ids.append(fid)

                await asyncio.gather(*(fetch_and_write(fid) for fid in body.file_ids))
    except Exception:
        Path(tmp_path).unlink(missing_ok=True)
        raise

    if not saved_ids:
        Path(tmp_path).unlink(missing_ok=True)
        raise HTTPException(status_code=404, detail="No selected photos could be downloaded.")

    store.update_photo_marks(folder_id, saved_ids, is_saved=True)
    return FileResponse(
        path=tmp_path,
        media_type="application/zip",
        filename="momentmatch_photos.zip",
        headers={
            "X-MomentMatch-Copied": str(len(saved_ids)),
            "X-MomentMatch-Total": str(len(body.file_ids)),
        },
        background=BackgroundTask(lambda p=tmp_path: Path(p).unlink(missing_ok=True)),
    )


async def _run_drive_export_job(
    export_id: str,
    folder_id: str,
    file_ids: list[str],
    dest_folder_id: str,
    oauth_token: str,
) -> None:
    status_obj = _drive_exports[export_id]
    api_key = settings.google_drive_api_key or None
    sem = asyncio.Semaphore(5)
    lock = asyncio.Lock()
    copied_ids: list[str] = []

    try:
        limits = httpx.Limits(max_connections=10, max_keepalive_connections=6)
        async with httpx.AsyncClient(timeout=60.0, follow_redirects=True, limits=limits) as client:
            async def copy_one(fid: str) -> None:
                row = store.get_photo_location(folder_id, fid)
                if row is None:
                    async with lock:
                        status_obj.failed += 1
                    return
                ok = False
                try:
                    async with sem:
                        ok = await copy_or_upload_to_drive_folder(
                            client=client,
                            oauth_token=oauth_token,
                            dest_folder_id=dest_folder_id,
                            file_id=fid,
                            file_name=row["name"],
                            mime_type=row["mime_type"] or "image/jpeg",
                            local_path=row["local_path"],
                            api_key=api_key,
                        )
                except DriveAccessError as exc:
                    async with lock:
                        status_obj.error = str(exc)
                    ok = False
                except Exception:
                    ok = False

                async with lock:
                    if ok:
                        status_obj.copied += 1
                        copied_ids.append(fid)
                    else:
                        status_obj.failed += 1
                    done = status_obj.copied + status_obj.failed
                    status_obj.message = f"Saved {status_obj.copied} / {status_obj.total} photos to your Google Drive..."
                    if done % 10 == 0:
                        await asyncio.sleep(0)

            await asyncio.gather(*(copy_one(fid) for fid in file_ids))

        if copied_ids:
            store.update_photo_marks(folder_id, copied_ids, is_saved=True)

        status_obj.status = "completed" if status_obj.copied > 0 else "failed"
        if status_obj.copied > 0:
            status_obj.message = (
                f"Done! {status_obj.copied} photos saved to your Google Drive folder."
                if status_obj.failed == 0
                else f"Saved {status_obj.copied} of {status_obj.total} photos ({status_obj.failed} failed)."
            )
        else:
            status_obj.error = status_obj.error or "Could not save photos to Google Drive."
            status_obj.message = "Google Drive export failed."
    except Exception as exc:
        status_obj.status = "failed"
        status_obj.error = str(exc)
        status_obj.message = "Google Drive export failed."


@app.post("/api/photos/{folder_id}/drive-export", response_model=DriveExportStatus)
async def start_drive_export(
    folder_id: str,
    body: DriveExportRequest,
    background_tasks: BackgroundTasks,
):
    """Create a folder in the user's Google Drive and copy selected matched photos into it."""
    async with httpx.AsyncClient(timeout=30.0, follow_redirects=True) as client:
        try:
            dest_folder_id, folder_url = await create_drive_folder(
                client=client,
                oauth_token=body.oauth_token,
                folder_name=body.folder_name,
                make_public=body.make_public,
            )
        except DriveAccessError as exc:
            status_code = 401 if "expired" in str(exc).lower() or "sign in" in str(exc).lower() else 400
            raise HTTPException(status_code=status_code, detail=str(exc)) from exc

    export_id = uuid.uuid4().hex[:16]
    status_obj = DriveExportStatus(
        export_id=export_id,
        status="running",
        folder_id=dest_folder_id,
        folder_url=folder_url,
        folder_name=body.folder_name.strip() or "MomentMatch Photos",
        total=len(body.file_ids),
        copied=0,
        failed=0,
        message=f"Creating folder and saving {len(body.file_ids)} photos to Google Drive...",
    )
    _drive_exports[export_id] = status_obj
    background_tasks.add_task(
        _run_drive_export_job,
        export_id,
        folder_id,
        body.file_ids,
        dest_folder_id,
        body.oauth_token,
    )
    return status_obj


@app.get("/api/drive-exports/{export_id}", response_model=DriveExportStatus)
async def get_drive_export_status(export_id: str):
    status_obj = _drive_exports.get(export_id)
    if status_obj is None:
        raise HTTPException(status_code=404, detail="Drive export job not found.")
    return status_obj


async def _fetch_reel_slide_bytes(
    client: httpx.AsyncClient,
    folder_id: str,
    file_id: str,
    oauth_token: Optional[str],
) -> Optional[ReelSlide]:
    row = store.get_photo_location(folder_id, file_id)
    if row is None:
        return None
    chapter = row["folder_path"].split("/")[0] if row["folder_path"] else "Highlights"
    local_path = row["local_path"]
    if local_path and Path(local_path).is_file():
        return ReelSlide(raw_bytes=Path(local_path).read_bytes(), chapter=chapter)

    drive_thumb = row["thumbnail_url"]
    if drive_thumb:
        hd_thumb = resize_drive_thumbnail(drive_thumb, 1280)
        headers = {"Authorization": f"Bearer {oauth_token}"} if oauth_token else {}
        try:
            resp = await client.get(hd_thumb, headers=headers)
            if resp.status_code == 200 and resp.content:
                return ReelSlide(raw_bytes=resp.content, chapter=chapter)
        except httpx.HTTPError:
            pass

    cache_path = _thumb_cache_path(folder_id, file_id)
    if cache_path.is_file():
        return ReelSlide(raw_bytes=cache_path.read_bytes(), chapter=chapter)

    try:
        raw, _ = await fetch_full_resolution_photo(
            file_id=file_id,
            local_path=local_path,
            api_key=settings.google_drive_api_key or None,
            oauth_token=oauth_token,
            client=client,
        )
        return ReelSlide(raw_bytes=raw, chapter=chapter)
    except DriveAccessError:
        return None


async def _run_reel_job(
    reel_id: str,
    folder_id: str,
    file_ids: list[str],
    template: ReelTemplateId,
    title: str,
    include_music: bool,
    oauth_token: Optional[str],
    custom_audio_bytes: Optional[bytes],
    custom_audio_ext: str,
    base_url: str,
) -> None:
    status_obj = _reel_jobs[reel_id]
    try:
        sem = asyncio.Semaphore(5)
        limits = httpx.Limits(max_connections=8, max_keepalive_connections=5)
        async with httpx.AsyncClient(timeout=45.0, follow_redirects=True, limits=limits) as client:
            async def get_one(fid: str) -> Optional[ReelSlide]:
                async with sem:
                    return await _fetch_reel_slide_bytes(client, folder_id, fid, oauth_token)

            fetched = await asyncio.gather(*(get_one(fid) for fid in file_ids))

        slides = [s for s in fetched if s is not None]
        if not slides:
            raise RuntimeError("Could not download photos for the reel.")

        out_path = settings.data_dir / "reels" / f"{reel_id}.mp4"
        status_obj.message = f"Rendering {template.value} reel ({len(slides)} photos)..."

        def on_prog(done: int, total: int) -> None:
            status_obj.rendered = done
            status_obj.total = total
            status_obj.progress_pct = min(95, int((done / max(1, total)) * 90))
            status_obj.message = f"Rendering slide {done} / {total}..."

        await asyncio.to_thread(
            build_trending_reel_mp4,
            slides,
            out_path,
            template,
            title,
            include_music,
            custom_audio_bytes,
            custom_audio_ext,
            on_prog,
        )
        _reel_paths[reel_id] = out_path
        status_obj.status = "completed"
        status_obj.rendered = len(slides)
        status_obj.total = len(slides)
        status_obj.progress_pct = 100
        status_obj.download_url = f"{base_url}/api/reels/{reel_id}/download"
        status_obj.message = "Trending MP4 Reel is ready!"
    except Exception as exc:
        status_obj.status = "failed"
        status_obj.error = str(exc)
        status_obj.message = "Reel rendering failed."


@app.post("/api/scans/{job_id}/reel", response_model=ReelJobStatus)
async def create_trending_reel(
    job_id: str,
    request: Request,
    background_tasks: BackgroundTasks,
    file_ids: str = Form(...),
    template: ReelTemplateId = Form(ReelTemplateId.BEAT_DROP),
    title: str = Form("My Wedding Highlights"),
    include_music: bool = Form(True),
    oauth_token: Optional[str] = Form(None),
    audio_file: Optional[UploadFile] = File(default=None),
):
    """Render a vertical 9:16 trending MP4 reel from selected matched photos."""
    job_row = store.get_job(job_id)
    if job_row is None:
        raise HTTPException(status_code=404, detail="Scan job not found.")

    try:
        parsed_ids = json.loads(file_ids)
        if not isinstance(parsed_ids, list):
            raise ValueError
    except Exception:
        parsed_ids = [x.strip() for x in file_ids.split(",") if x.strip()]

    clean_ids = [str(fid) for fid in parsed_ids if fid][:25]
    if not clean_ids:
        raise HTTPException(status_code=400, detail="Select at least 1 photo to create a reel.")

    audio_bytes: Optional[bytes] = None
    audio_ext = ".mp3"
    if audio_file is not None and audio_file.filename:
        raw_audio = await audio_file.read()
        if raw_audio:
            audio_bytes = raw_audio
            audio_ext = Path(audio_file.filename).suffix or ".mp3"

    reel_id = uuid.uuid4().hex[:16]
    status_obj = ReelJobStatus(
        reel_id=reel_id,
        status="running",
        template=template,
        total=len(clean_ids),
        rendered=0,
        progress_pct=5,
        message=f"Preparing {len(clean_ids)} photos for your reel...",
    )
    _reel_jobs[reel_id] = status_obj
    background_tasks.add_task(
        _run_reel_job,
        reel_id,
        job_row["folder_id"],
        clean_ids,
        template,
        title.strip() or "My Wedding Highlights",
        include_music,
        oauth_token,
        audio_bytes,
        audio_ext,
        _base_url(request),
    )
    return status_obj


@app.get("/api/reels/{reel_id}", response_model=ReelJobStatus)
async def get_reel_status(reel_id: str):
    status_obj = _reel_jobs.get(reel_id)
    if status_obj is None:
        raise HTTPException(status_code=404, detail="Reel job not found.")
    return status_obj


@app.get("/api/reels/{reel_id}/download")
async def download_reel_mp4(reel_id: str):
    path = _reel_paths.get(reel_id)
    if path is None or not path.is_file():
        raise HTTPException(status_code=404, detail="Reel MP4 file not found.")
    return FileResponse(
        path=str(path),
        media_type="video/mp4",
        filename=f"momentmatch_reel_{reel_id}.mp4",
    )


@app.get("/api/photos/{folder_id}/{file_id}/download")
async def download_full_photo(
    folder_id: str,
    file_id: str,
    oauth_token: Optional[str] = Query(None),
):
    row = store.get_photo_location(folder_id, file_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Photo not found.")
    try:
        raw, mime = await fetch_full_resolution_photo(
            file_id=file_id,
            local_path=row["local_path"],
            api_key=settings.google_drive_api_key or None,
            oauth_token=oauth_token,
        )
    except DriveAccessError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    store.update_photo_marks(folder_id, [file_id], is_saved=True)
    safe_name = row["name"].replace('"', "")
    return Response(
        content=raw,
        media_type=mime,
        headers={"Content-Disposition": f'attachment; filename="{safe_name}"'},
    )


if (settings.web_dir / "index.html").is_file():
    app.mount("/", StaticFiles(directory=str(settings.web_dir), html=True), name="web")
