"""Unit and API integration tests for MomentMatch backend."""

from __future__ import annotations

from pathlib import Path
from PIL import Image
import numpy as np
from fastapi.testclient import TestClient

from app.config import SensitivityMode
from app.drive_client import DriveAccessError, extract_source_id, resize_drive_thumbnail
from app import main as main_mod
from app.store import EventVectorStore


def test_extract_drive_folder_id_variants():
    assert extract_source_id("https://drive.google.com/drive/folders/1AbCDefGhIjKlMnOpQrStUvWxYz?usp=sharing") == (
        "gdrive",
        "1AbCDefGhIjKlMnOpQrStUvWxYz",
    )
    assert extract_source_id("https://drive.google.com/drive/u/0/folders/9XyZ_0123456789abcd") == (
        "gdrive",
        "9XyZ_0123456789abcd",
    )
    assert extract_source_id("https://drive.google.com/open?id=1AbCDefGhIjKlMnOpQr") == (
        "gdrive",
        "1AbCDefGhIjKlMnOpQr",
    )
    assert extract_source_id("1AbCDefGhIjKlMnOpQrStUvWxYz") == ("gdrive", "1AbCDefGhIjKlMnOpQrStUvWxYz")

    try:
        extract_source_id("https://example.com/not-drive")
        assert False, "Expected DriveAccessError"
    except DriveAccessError:
        pass


def test_resize_drive_thumbnail():
    assert resize_drive_thumbnail("https://lh3.googleusercontent.com/abc=s220", 1280) == (
        "https://lh3.googleusercontent.com/abc=s1280"
    )
    assert resize_drive_thumbnail("https://lh3.googleusercontent.com/abc", 1024) == (
        "https://lh3.googleusercontent.com/abc=s1024"
    )


def test_vector_store_matching_and_sensitivity(tmp_path: Path):
    db = EventVectorStore(tmp_path / "test.db", ttl_days=7)
    target = np.zeros(512, dtype=np.float32)
    target[0] = 1.0

    close_face = np.zeros(512, dtype=np.float32)
    close_face[0], close_face[1] = 0.8, 0.6  # cosine sim = 0.8

    broad_face = np.zeros(512, dtype=np.float32)
    broad_face[0], broad_face[1] = 0.32, np.sqrt(1.0 - 0.32**2)  # cosine sim = 0.32 (balanced=0.36, broad=0.28)

    stranger = np.zeros(512, dtype=np.float32)
    stranger[2] = 1.0  # cosine sim = 0.0

    db.reset_folder_index("fld1", total_photos=3)
    db.save_photo_faces("fld1", "f1", "solo.jpg", "image/jpeg", "", "", None, 1000, 800, [(0.98, close_face)])
    db.save_photo_faces(
        "fld1",
        "f2",
        "group.jpg",
        "image/jpeg",
        "Sangeet",
        "",
        None,
        1200,
        900,
        [(0.95, stranger), (0.91, broad_face)],
    )
    db.save_photo_faces("fld1", "f3", "other.jpg", "image/jpeg", "", "", None, 800, 600, [(0.99, stranger)])
    db.mark_folder_completed("fld1", indexed_faces=4)

    strict_hits = db.search_matches("fld1", target, SensitivityMode.STRICT, "http://testserver")
    assert [m.file_id for m in strict_hits] == ["f1"]
    assert strict_hits[0].is_group_photo is False

    broad_hits = db.search_matches("fld1", target, SensitivityMode.BROAD, "http://testserver")
    assert [m.file_id for m in broad_hits] == ["f1", "f2"]
    assert broad_hits[1].is_group_photo is True
    assert broad_hits[1].face_count == 2


def test_end_to_end_scan_cache_and_requery(tmp_path: Path, monkeypatch):
    # Create dummy JPEG event folder & selfie
    event_dir = tmp_path / "wedding_photos"
    event_dir.mkdir()
    for fname in ("a_match.jpg", "b_stranger.jpg"):
        img = Image.new("RGB", (64, 64), color=(200, 120, 90) if "match" in fname else (40, 80, 160))
        img.save(event_dir / fname, format="JPEG")

    selfie_path = tmp_path / "selfie.jpg"
    Image.new("RGB", (64, 64), color=(200, 120, 90)).save(selfie_path, format="JPEG")

    test_store = EventVectorStore(tmp_path / "api.db", ttl_days=7, thumbs_dir=tmp_path / "thumbs")
    monkeypatch.setattr(main_mod, "store", test_store)

    v_match = np.zeros(512, dtype=np.float32)
    v_match[0] = 1.0
    v_other = np.zeros(512, dtype=np.float32)
    v_other[1] = 1.0

    class FakeEngine:
        def encode_reference_selfies(self, _raws):
            return v_match

        def detect_and_embed(self, raw_bytes):
            # Inspect RGB corner pixel to differentiate match vs stranger deterministically.
            import io
            with Image.open(io.BytesIO(raw_bytes)) as im:
                r, _, _ = im.getpixel((0, 0))
            if r > 150:
                return [(0.97, v_match, (5, 5, 55, 55))]
            return [(0.95, v_other, (5, 5, 55, 55))]

    monkeypatch.setattr(main_mod, "engine", FakeEngine())

    with TestClient(main_mod.app) as client:
        with open(selfie_path, "rb") as sf:
            res = client.post(
                "/api/scans",
                data={"drive_url": f"local://{event_dir}", "sensitivity": "balanced"},
                files={"selfies": ("selfie.jpg", sf, "image/jpeg")},
            )
        assert res.status_code == 200
        job_id = res.json()["job_id"]

        status_res = client.get(f"/api/scans/{job_id}")
        assert status_res.status_code == 200
        body = status_res.json()
        assert body["status"] == "completed"
        assert body["total_photos"] == 2
        assert len(body["matches"]) == 1
        assert body["matches"][0]["name"] == "a_match.jpg"

        # Second scan on same event folder should hit the instant event cache
        with open(selfie_path, "rb") as sf:
            cached_res = client.post(
                "/api/scans",
                data={"drive_url": f"local://{event_dir}", "sensitivity": "strict"},
                files={"selfies": ("selfie.jpg", sf, "image/jpeg")},
            )
        assert cached_res.status_code == 200
        assert cached_res.json()["cached"] is True
        assert cached_res.json()["status"] == "completed"

        # Requery sensitivity without re-scanning
        req_res = client.post(f"/api/scans/{job_id}/requery", json={"sensitivity": "broad"})
        assert req_res.status_code == 200
        assert req_res.json()["sensitivity"] == "broad"

        # Thumbnail endpoint serves cached JPEG quickly
        thumb_url = body["matches"][0]["thumbnail_url"].replace("http://testserver", "")
        thumb_res = client.get(thumb_url)
        assert thumb_res.status_code == 200
        assert thumb_res.headers["content-type"].startswith("image/jpeg")

        # Full-res download works
        dl_url = body["matches"][0]["download_url"].replace("http://testserver", "")
        dl_res = client.get(dl_url)
        assert dl_res.status_code == 200
        assert len(dl_res.content) > 100

        # Recent scans list includes completed scan
        recent_res = client.get("/api/scans")
        assert recent_res.status_code == 200
        assert len(recent_res.json()) >= 1

        # ZIP batch download works
        zip_res = client.post(
            f"/api/photos/{body['folder_id']}/zip",
            json={"file_ids": [body["matches"][0]["file_id"]]},
        )
        assert zip_res.status_code == 200
        assert zip_res.headers["content-type"] == "application/zip"
        assert len(zip_res.content) > 100

        # Reference selfie was persisted and can be reused without re-uploading
        prof = client.get("/api/profile/selfie")
        assert prof.status_code == 200
        assert prof.json()["has_saved"] is True
        assert prof.json()["selfie_count"] == 1
        img_res = client.get("/api/profile/selfie/image")
        assert img_res.status_code == 200
        assert img_res.headers["content-type"].startswith("image/jpeg")

        reuse_res = client.post(
            "/api/scans",
            data={
                "drive_url": f"local://{event_dir}",
                "sensitivity": "balanced",
                "use_saved_selfie": "true",
            },
        )
        assert reuse_res.status_code == 200
        assert len(reuse_res.json()["matches"]) == 1

        del_res = client.delete("/api/profile/selfie")
        assert del_res.status_code == 200
        assert del_res.json()["has_saved"] is False


def test_multi_profile_duo_matching_and_favorites(tmp_path: Path, monkeypatch):
    test_store = EventVectorStore(tmp_path / "duo.db", ttl_days=7, thumbs_dir=tmp_path / "thumbs")
    monkeypatch.setattr(main_mod, "store", test_store)

    v_me = np.zeros(512, dtype=np.float32)
    v_me[0] = 1.0
    v_mom = np.zeros(512, dtype=np.float32)
    v_mom[1] = 1.0
    v_stranger = np.zeros(512, dtype=np.float32)
    v_stranger[2] = 1.0

    img_me = tmp_path / "me.jpg"
    img_mom = tmp_path / "mom.jpg"
    Image.new("RGB", (64, 64), (210, 100, 100)).save(img_me, "JPEG")
    Image.new("RGB", (64, 64), (100, 210, 100)).save(img_mom, "JPEG")

    class DuoFakeEngine:
        def encode_reference_selfies(self, raws):
            import io
            with Image.open(io.BytesIO(raws[0])) as im:
                r, g, _ = im.getpixel((0, 0))
            return v_me if r > g else v_mom

    monkeypatch.setattr(main_mod, "engine", DuoFakeEngine())

    test_store.reset_folder_index("evt1", total_photos=3)
    test_store.save_photo_faces("evt1", "p_solo_me", "solo_me.jpg", "image/jpeg", "Haldi", "", None, 800, 600, [(0.98, v_me)])
    test_store.save_photo_faces("evt1", "p_duo", "together.jpg", "image/jpeg", "Sangeet", "", None, 1000, 800, [(0.97, v_me), (0.96, v_mom)])
    test_store.save_photo_faces("evt1", "p_mom", "mom_only.jpg", "image/jpeg", "Wedding", "", None, 800, 600, [(0.98, v_mom), (0.92, v_stranger)])
    test_store.mark_folder_completed("evt1", indexed_faces=5)

    with TestClient(main_mod.app) as client:
        with open(img_me, "rb") as f1, open(img_mom, "rb") as f2:
            p1 = client.post("/api/profiles", data={"name": "Me"}, files={"selfies": ("me.jpg", f1, "image/jpeg")}).json()
            p2 = client.post("/api/profiles", data={"name": "Mom"}, files={"selfies": ("mom.jpg", f2, "image/jpeg")}).json()

        profs = client.get("/api/profiles").json()
        assert len(profs) == 2

        test_store.create_job("job_duo", "evt1", SensitivityMode.BALANCED, v_me, profile_id=p1["profile_id"], cached=True)
        test_store.update_job("job_duo", status=main_mod.ScanJobStatus.COMPLETED, total_photos=3, scanned_photos=3, indexed_faces=5)

        # Favorite mark persists on matched photos
        mk = client.post("/api/folders/evt1/marks", json={"file_ids": ["p_duo"], "is_favorite": True})
        assert mk.status_code == 200

        base_job = client.get("/api/scans/job_duo").json()
        assert [m["file_id"] for m in base_job["matches"]] == ["p_solo_me", "p_duo"]
        assert base_job["favorite_count"] == 1

        # Duo filter: only photos containing BOTH Me and Mom
        duo_job = client.post("/api/scans/job_duo/requery", json={"partner_profile_id": p2["profile_id"]}).json()
        assert [m["file_id"] for m in duo_job["matches"]] == ["p_duo"]

        # Switch primary profile to Mom without partner filter
        mom_job = client.post("/api/scans/job_duo/requery", json={"profile_id": p2["profile_id"], "clear_partner": True}).json()
        assert {m["file_id"] for m in mom_job["matches"]} == {"p_duo", "p_mom"}


def test_drive_export_creates_folder_and_copies_all_photos(tmp_path: Path, monkeypatch):
    test_store = EventVectorStore(tmp_path / "export.db", ttl_days=7, thumbs_dir=tmp_path / "thumbs")
    monkeypatch.setattr(main_mod, "store", test_store)

    v_me = np.zeros(512, dtype=np.float32)
    v_me[0] = 1.0

    test_store.reset_folder_index("evt_exp", total_photos=2)
    test_store.save_photo_faces("evt_exp", "f1", "img1.jpg", "image/jpeg", "", "", None, 800, 600, [(0.98, v_me)])
    test_store.save_photo_faces("evt_exp", "f2", "img2.jpg", "image/jpeg", "", "", None, 800, 600, [(0.97, v_me)])
    test_store.mark_folder_completed("evt_exp", indexed_faces=2)

    async def fake_create_drive_folder(client, oauth_token, folder_name, make_public=True):
        return "new_folder_123", "https://drive.google.com/drive/folders/new_folder_123"

    copied_calls = []

    async def fake_copy_or_upload(client, oauth_token, dest_folder_id, file_id, file_name, mime_type, local_path=None, api_key=None):
        copied_calls.append((dest_folder_id, file_id, file_name))
        return True

    monkeypatch.setattr(main_mod, "create_drive_folder", fake_create_drive_folder)
    monkeypatch.setattr(main_mod, "copy_or_upload_to_drive_folder", fake_copy_or_upload)

    with TestClient(main_mod.app) as client:
        res = client.post(
            "/api/photos/evt_exp/drive-export",
            json={
                "file_ids": ["f1", "f2"],
                "oauth_token": "ya29.fake_oauth_token_123456",
                "folder_name": "Tanya Wedding Picks",
                "make_public": True,
            },
        )
        assert res.status_code == 200
        exp = res.json()
        assert exp["folder_url"] == "https://drive.google.com/drive/folders/new_folder_123"

        status_res = client.get(f"/api/drive-exports/{exp['export_id']}")
        assert status_res.status_code == 200
        st = status_res.json()
        assert st["status"] == "completed"
        assert st["copied"] == 2
        assert st["failed"] == 0
        assert len(copied_calls) == 2
