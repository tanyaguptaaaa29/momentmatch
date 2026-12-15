"""FastAPI application: Drive link scanning, live progress tracking, vector matching, and photo streaming."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import io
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
from .face_engine import FaceEngine, NoFaceFoundError, make_jpeg_thumbnail
from .models import (
    DriveExportRequest,
    DriveExportStatus,
    PhotoMarkRequest,
    ProfileSummary,
    RecentScanSummary,
    RequeryRequest,
    SavedSelfieInfo,
    ScanJobStatus,
    ScanStatusResponse,
    ZipDownloadRequest,
)
from .store import EventVectorStore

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


@app.get("/health")
async def health():
    return {
        "status": "ok",
        "drive_api_key_configured": bool(settings.google_drive_api_key),
        "google_oauth_client_id": settings.google_oauth_client_id,
        "ttl_days": settings.index_ttl_days,
    }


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

    resolved_profile_id = profile_id
    if selfie_bytes:
        try:
            query_emb = await asyncio.to_thread(engine.encode_reference_selfies, selfie_bytes)
        except NoFaceFoundError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        preview = await asyncio.to_thread(make_jpeg_thumbnail, selfie_bytes[0], 320, 82)
        if not resolved_profile_id:
            clean_name = profile_name.strip() or "Me"
            resolved_profile_id = "default" if clean_name.lower() == "me" else f"p_{uuid.uuid4().hex[:8]}"
        store.save_profile(
            query_emb,
            len(selfie_bytes),
            preview,
            name=profile_name,
            profile_id=resolved_profile_id,
        )
    else:
        saved = store.get_profile_row(profile_id) if profile_id else store.get_saved_profile_row()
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
    return store.list_profiles(_base_url(request))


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
    clean_name = name.strip() or "Friend"
    pid = profile_id or ("default" if clean_name.lower() == "me" else f"p_{uuid.uuid4().hex[:8]}")
    summary = store.save_profile(emb, len(selfie_bytes), preview, name=clean_name, profile_id=pid)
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
async def remove_profile(profile_id: str):
    store.delete_profile(profile_id)
    return {"deleted": True, "profile_id": profile_id}


@app.get("/api/profile/selfie", response_model=SavedSelfieInfo)
async def get_saved_selfie(request: Request):
    row = store.get_saved_profile_row()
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
async def get_saved_selfie_image():
    row = store.get_saved_profile_row()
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
async def delete_saved_selfie():
    store.clear_saved_profile()
    return SavedSelfieInfo(has_saved=False)


@app.get("/api/scans", response_model=list[RecentScanSummary])
async def list_recent_scans(limit: int = Query(5, ge=1, le=20)):
    return store.list_recent_jobs(limit=limit)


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
