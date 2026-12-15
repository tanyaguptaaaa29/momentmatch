"""Recursive Google Drive v3 folder scanner and thumbnail/media fetcher."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
import hashlib
from pathlib import Path
import re
from typing import Optional
from urllib.parse import parse_qs, urlparse

import httpx

DRIVE_API_BASE = "https://www.googleapis.com/drive/v3/files"
FOLDER_MIME = "application/vnd.google-apps.folder"
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}


class DriveAccessError(RuntimeError):
    """Raised when a Google Drive link is invalid, private, or inaccessible."""


@dataclass(frozen=True)
class DrivePhoto:
    file_id: str
    name: str
    mime_type: str
    folder_path: str
    thumbnail_url: str
    width: Optional[int] = None
    height: Optional[int] = None
    local_path: Optional[str] = None


def extract_source_id(raw_url_or_id: str, allow_local: bool = True) -> tuple[str, str]:
    """Return ('local', path) or ('gdrive', folder_id) from a user-supplied link."""
    cleaned = raw_url_or_id.strip()
    if not cleaned:
        raise DriveAccessError("Please paste a valid Google Drive folder link.")

    if allow_local and cleaned.startswith("local://"):
        local_dir = Path(cleaned[len("local://"):]).expanduser().resolve()
        if not local_dir.is_dir():
            raise DriveAccessError(f"Local folder does not exist: {local_dir}")
        digest = hashlib.sha256(str(local_dir).encode("utf-8")).hexdigest()[:16]
        return "local", f"local_{digest}:{local_dir}"

    if re.fullmatch(r"[A-Za-z0-9_-]{12,}", cleaned):
        return "gdrive", cleaned

    parsed = urlparse(cleaned)
    if "drive.google.com" not in parsed.netloc:
        raise DriveAccessError("Link must be a Google Drive folder URL (drive.google.com/drive/folders/...).")

    folder_match = re.search(r"/folders/([A-Za-z0-9_-]+)", parsed.path)
    if folder_match:
        return "gdrive", folder_match.group(1)

    qs = parse_qs(parsed.query)
    if "id" in qs and qs["id"]:
        return "gdrive", qs["id"][0]

    raise DriveAccessError("Could not find a Google Drive folder ID in that URL. Share the folder link, not an individual file.")


def resize_drive_thumbnail(thumbnail_link: str, target_size: int) -> str:
    """Adjust Google Drive's =s220 thumbnail URL parameter to target_size."""
    if not thumbnail_link:
        return ""
    if re.search(r"=s\d+$", thumbnail_link):
        return re.sub(r"=s\d+$", f"=s{target_size}", thumbnail_link)
    return f"{thumbnail_link}=s{target_size}"


def _auth_params_and_headers(api_key: Optional[str], oauth_token: Optional[str]) -> tuple[dict[str, str], dict[str, str]]:
    params: dict[str, str] = {}
    headers: dict[str, str] = {}
    if oauth_token:
        headers["Authorization"] = f"Bearer {oauth_token}"
    elif api_key:
        params["key"] = api_key
    else:
        raise DriveAccessError(
            "No Google Drive credentials configured. Set GOOGLE_DRIVE_API_KEY in backend/.env "
            "or sign in with Google in the mobile app for private folders."
        )
    return params, headers


async def _drive_get_with_retry(
    client: httpx.AsyncClient,
    url: str,
    params: Optional[dict[str, str]] = None,
    headers: Optional[dict[str, str]] = None,
    retries: int = 3,
) -> httpx.Response:
    """Perform an HTTP GET with exponential backoff for rate limits and transient errors."""
    delay = 0.6
    last_exc: Optional[Exception] = None
    for attempt in range(retries + 1):
        try:
            resp = await client.get(url, params=params, headers=headers)
            if resp.status_code in (429, 500, 502, 503, 504) and attempt < retries:
                await asyncio.sleep(delay)
                delay *= 2.0
                continue
            return resp
        except httpx.HTTPError as exc:
            last_exc = exc
            if attempt >= retries:
                raise DriveAccessError(f"Network error contacting Google Drive: {exc}") from exc
            await asyncio.sleep(delay)
            delay *= 2.0
    raise DriveAccessError(f"Failed contacting Google Drive: {last_exc}")


async def list_folder_photos(
    source_kind: str,
    source_value: str,
    api_key: Optional[str] = None,
    oauth_token: Optional[str] = None,
    thumbnail_size: int = 1280,
    max_photos: int = 10000,
    max_depth: int = 6,
) -> tuple[str, list[DrivePhoto]]:
    """Recursively list all photos in a Google Drive folder (or local demo directory)."""
    if source_kind == "local":
        folder_id, raw_dir = source_value.split(":", 1)
        root_dir = Path(raw_dir)
        photos: list[DrivePhoto] = []
        for path in sorted(root_dir.rglob("*")):
            if not path.is_file() or path.suffix.lower() not in IMAGE_EXTS:
                continue
            rel = path.relative_to(root_dir)
            fid = hashlib.sha256(str(path).encode("utf-8")).hexdigest()[:20]
            photos.append(
                DrivePhoto(
                    file_id=fid,
                    name=path.name,
                    mime_type="image/png" if path.suffix.lower() == ".png" else "image/jpeg",
                    folder_path=str(rel.parent) if str(rel.parent) != "." else "",
                    thumbnail_url="",
                    local_path=str(path),
                )
            )
            if len(photos) >= max_photos:
                break
        return folder_id, photos

    auth_params, auth_headers = _auth_params_and_headers(api_key, oauth_token)
    photos = []
    visited_folders: set[str] = set()
    queue: list[tuple[str, str, int]] = [(source_value, "", 0)]

    async with httpx.AsyncClient(timeout=30.0, follow_redirects=True) as client:
        while queue and len(photos) < max_photos:
            current_id, prefix, depth = queue.pop(0)
            if current_id in visited_folders or depth > max_depth:
                continue
            visited_folders.add(current_id)

            page_token: Optional[str] = None
            while len(photos) < max_photos:
                query = f"'{current_id}' in parents and trashed = false"
                params = {
                    **auth_params,
                    "q": query,
                    "pageSize": "1000",
                    "supportsAllDrives": "true",
                    "includeItemsFromAllDrives": "true",
                    "fields": "nextPageToken, files(id, name, mimeType, thumbnailLink, imageMediaMetadata(width, height))",
                }
                if page_token:
                    params["pageToken"] = page_token

                resp = await _drive_get_with_retry(client, DRIVE_API_BASE, params=params, headers=auth_headers)
                if resp.status_code == 404:
                    raise DriveAccessError("Google Drive folder was not found or its link has expired.")
                if resp.status_code in (401, 403):
                    raise DriveAccessError(
                        "Cannot access this Google Drive folder. Ensure sharing is set to 'Anyone with the link' "
                        "or sign in with an authorized Google account."
                    )
                if resp.status_code >= 400:
                    raise DriveAccessError(f"Google Drive API error ({resp.status_code}): {resp.text[:200]}")

                payload = resp.json()
                for item in payload.get("files", []):
                    mime = item.get("mimeType", "")
                    fid = item["id"]
                    name = item.get("name", fid)
                    if mime == FOLDER_MIME:
                        next_prefix = f"{prefix}/{name}".strip("/")
                        queue.append((fid, next_prefix, depth + 1))
                    elif mime.startswith("image/"):
                        meta = item.get("imageMediaMetadata") or {}
                        thumb = resize_drive_thumbnail(item.get("thumbnailLink", ""), thumbnail_size)
                        photos.append(
                            DrivePhoto(
                                file_id=fid,
                                name=name,
                                mime_type=mime,
                                folder_path=prefix,
                                thumbnail_url=thumb,
                                width=meta.get("width"),
                                height=meta.get("height"),
                            )
                        )
                        if len(photos) >= max_photos:
                            break

                page_token = payload.get("nextPageToken")
                if not page_token:
                    break

    return source_value, photos


async def fetch_photo_scan_bytes(
    client: httpx.AsyncClient,
    photo: DrivePhoto,
    api_key: Optional[str] = None,
    oauth_token: Optional[str] = None,
) -> bytes:
    """Download resized thumbnail bytes for fast face detection (or read local image)."""
    if photo.local_path:
        return Path(photo.local_path).read_bytes()

    headers = {"Authorization": f"Bearer {oauth_token}"} if oauth_token else {}
    if photo.thumbnail_url:
        resp = await _drive_get_with_retry(client, photo.thumbnail_url, headers=headers)
        if resp.status_code == 200 and resp.content:
            return resp.content

    params: dict[str, str] = {"alt": "media"}
    if not oauth_token and api_key:
        params["key"] = api_key
    media_url = f"{DRIVE_API_BASE}/{photo.file_id}"
    resp = await _drive_get_with_retry(client, media_url, params=params, headers=headers)
    if resp.status_code != 200:
        raise DriveAccessError(f"Unable to fetch photo {photo.name} ({resp.status_code})")
    return resp.content


async def fetch_full_resolution_photo(
    file_id: str,
    local_path: Optional[str] = None,
    api_key: Optional[str] = None,
    oauth_token: Optional[str] = None,
) -> tuple[bytes, str]:
    """Fetch original full-resolution photo bytes for user-selected downloads."""
    if local_path:
        p = Path(local_path)
        if not p.is_file():
            raise DriveAccessError("Local photo no longer exists.")
        mime = "image/png" if p.suffix.lower() == ".png" else "image/jpeg"
        return p.read_bytes(), mime

    auth_params, auth_headers = _auth_params_and_headers(api_key, oauth_token)
    async with httpx.AsyncClient(timeout=60.0, follow_redirects=True) as client:
        resp = await _drive_get_with_retry(
            client,
            f"{DRIVE_API_BASE}/{file_id}",
            params={**auth_params, "alt": "media", "supportsAllDrives": "true"},
            headers=auth_headers,
        )
        if resp.status_code != 200:
            raise DriveAccessError(f"Failed downloading full-resolution file ({resp.status_code}).")
        mime = resp.headers.get("content-type", "image/jpeg")
        return resp.content, mime
