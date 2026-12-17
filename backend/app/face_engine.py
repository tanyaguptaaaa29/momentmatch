"""High-accuracy face detection (SCRFD-10GF) and recognition (ArcFace W600K) via ONNX Runtime."""

from __future__ import annotations

import io
from pathlib import Path
import threading
import zipfile
from typing import Optional

import cv2
import httpx
import numpy as np
import onnxruntime as ort
from PIL import Image, ImageOps

BUFFALO_L_URL = "https://github.com/deepinsight/insightface/releases/download/v0.7/buffalo_l.zip"
BUFFALO_S_URL = "https://github.com/deepinsight/insightface/releases/download/v0.7/buffalo_s.zip"

# Canonical 5-point facial landmarks for 112x112 ArcFace alignment.
ARCFACE_REF_PTS = np.array(
    [
        [38.2946, 51.6963],
        [73.5318, 51.5014],
        [56.0252, 71.7366],
        [41.5493, 92.3655],
        [70.7299, 92.2041],
    ],
    dtype=np.float32,
)


class NoFaceFoundError(ValueError):
    """Raised when no clear face is detected in a user-provided reference selfie."""


def decode_image_rgb(raw_bytes: bytes) -> Optional[np.ndarray]:
    """Decode JPEG/PNG/WebP bytes to an EXIF-corrected RGB uint8 NumPy array."""
    try:
        with Image.open(io.BytesIO(raw_bytes)) as img:
            img = ImageOps.exif_transpose(img).convert("RGB")
            return np.asarray(img, dtype=np.uint8)
    except Exception:
        return None


def make_jpeg_thumbnail(raw_bytes: bytes, max_px: int = 560, quality: int = 78) -> Optional[bytes]:
    """Create a fast, EXIF-corrected JPEG preview thumbnail for gallery rendering."""
    try:
        with Image.open(io.BytesIO(raw_bytes)) as img:
            img = ImageOps.exif_transpose(img).convert("RGB")
            img.thumbnail((max_px, max_px), Image.Resampling.BILINEAR)
            out = io.BytesIO()
            img.save(out, format="JPEG", quality=quality)
            return out.getvalue()
    except Exception:
        return None


def crop_face_avatar_jpeg(
    raw_bytes: bytes,
    bbox: tuple[int, int, int, int],
    size: int = 128,
    quality: int = 84,
) -> Optional[bytes]:
    """Crop a padded square face avatar from an EXIF-corrected image."""
    try:
        with Image.open(io.BytesIO(raw_bytes)) as img:
            img = ImageOps.exif_transpose(img).convert("RGB")
            iw, ih = img.size
            x1, y1, x2, y2 = bbox
            bw, bh = max(1, x2 - x1), max(1, y2 - y1)
            side = int(max(bw, bh) * 1.45)
            cx, cy = (x1 + x2) // 2, (y1 + y2) // 2
            left = max(0, cx - side // 2)
            top = max(0, cy - int(side * 0.48))
            right = min(iw, left + side)
            bottom = min(ih, top + side)
            if right <= left or bottom <= top:
                return None
            crop = img.crop((left, top, right, bottom)).resize((size, size), Image.Resampling.BILINEAR)
            out = io.BytesIO()
            crop.save(out, format="JPEG", quality=quality)
            return out.getvalue()
    except Exception:
        return None


def l2_normalize(vec: np.ndarray) -> np.ndarray:
    norm = float(np.linalg.norm(vec))
    if norm <= 1e-12:
        return vec.astype(np.float32)
    return (vec / norm).astype(np.float32)


def _nms(boxes: np.ndarray, scores: np.ndarray, iou_thresh: float = 0.4) -> list[int]:
    if len(boxes) == 0:
        return []
    x1, y1, x2, y2 = boxes[:, 0], boxes[:, 1], boxes[:, 2], boxes[:, 3]
    areas = np.maximum(0.0, x2 - x1 + 1.0) * np.maximum(0.0, y2 - y1 + 1.0)
    order = scores.argsort()[::-1]
    keep: list[int] = []
    while order.size > 0:
        i = int(order[0])
        keep.append(i)
        if order.size == 1:
            break
        xx1 = np.maximum(x1[i], x1[order[1:]])
        yy1 = np.maximum(y1[i], y1[order[1:]])
        xx2 = np.minimum(x2[i], x2[order[1:]])
        yy2 = np.minimum(y2[i], y2[order[1:]])
        w = np.maximum(0.0, xx2 - xx1 + 1.0)
        h = np.maximum(0.0, yy2 - yy1 + 1.0)
        inter = w * h
        iou = inter / (areas[i] + areas[order[1:]] - inter + 1e-9)
        inds = np.where(iou <= iou_thresh)[0]
        order = order[inds + 1]
    return keep


def _align_face_112(rgb: np.ndarray, kps: np.ndarray) -> np.ndarray:
    """Warp a detected face to canonical 112x112 coordinates using 5 landmarks."""
    mat, _ = cv2.estimateAffinePartial2D(kps.astype(np.float32), ARCFACE_REF_PTS, method=cv2.LMEDS)
    if mat is None:
        return cv2.resize(rgb, (112, 112), interpolation=cv2.INTER_LINEAR)
    return cv2.warpAffine(rgb, mat, (112, 112), flags=cv2.INTER_LINEAR, borderValue=0)


class FaceEngine:
    """Thread-safe SCRFD + ArcFace pipeline backed by ONNX Runtime."""

    def __init__(
        self,
        models_dir: Path,
        min_det_score: float = 0.50,
        min_face_px: int = 24,
        rec_model: str = "w600k_r50.onnx",
        ort_intra_threads: int = 2,
        det_size: int = 640,
    ) -> None:
        self.models_dir = models_dir
        self.min_det_score = min_det_score
        self.min_face_px = min_face_px
        self.rec_model = rec_model
        self.ort_intra_threads = max(1, ort_intra_threads)
        self.det_size = det_size if det_size in (320, 480, 640) else 640
        self._lock = threading.Lock()
        self._det_sess: Optional[ort.InferenceSession] = None
        self._rec_sess: Optional[ort.InferenceSession] = None
        self._anchor_cache: dict[tuple[int, int, int], np.ndarray] = {}

    def _download_from_pack(self, url: str, target_names: set[str], tmp_zip_name: str) -> None:
        self.models_dir.mkdir(parents=True, exist_ok=True)
        zip_path = self.models_dir / tmp_zip_name
        if not zip_path.is_file():
            with httpx.Client(timeout=180.0, follow_redirects=True) as client:
                with client.stream("GET", url) as resp:
                    resp.raise_for_status()
                    with open(zip_path, "wb") as f:
                        for chunk in resp.iter_bytes(chunk_size=1024 * 256):
                            f.write(chunk)
        with zipfile.ZipFile(zip_path, "r") as zf:
            for member in zf.namelist():
                base = Path(member).name
                if base in target_names:
                    target = self.models_dir / base
                    with zf.open(member) as src, open(target, "wb") as dst:
                        dst.write(src.read())
        zip_path.unlink(missing_ok=True)

    def ensure_models(self) -> tuple[Path, Path]:
        det_path = self.models_dir / "det_500m.onnx"
        rec_path = self.models_dir / self.rec_model
        if self.rec_model == "w600k_mbf.onnx":
            if not det_path.is_file() or not rec_path.is_file():
                self._download_from_pack(BUFFALO_S_URL, {"det_500m.onnx", "w600k_mbf.onnx"}, "buffalo_s.zip")
        else:
            if not det_path.is_file():
                self._download_from_pack(BUFFALO_S_URL, {"det_500m.onnx"}, "buffalo_s.zip")
            if not rec_path.is_file():
                self._download_from_pack(BUFFALO_L_URL, {self.rec_model}, "buffalo_l.zip")
        if not det_path.is_file() or not rec_path.is_file():
            raise RuntimeError(f"Failed extracting det_500m.onnx and {self.rec_model}")
        return det_path, rec_path

    def _load(self) -> None:
        if self._det_sess is not None and self._rec_sess is not None:
            return
        with self._lock:
            if self._det_sess is not None and self._rec_sess is not None:
                return
            det_path, rec_path = self.ensure_models()
            rec_providers: list[str] = ["CPUExecutionProvider"]
            available = ort.get_available_providers()
            if "CUDAExecutionProvider" in available:
                rec_providers = ["CUDAExecutionProvider", "CPUExecutionProvider"]
            elif "CoreMLExecutionProvider" in available:
                rec_providers = ["CoreMLExecutionProvider", "CPUExecutionProvider"]

            # det_500m runs at ~13.8 ms directly on CPU without CoreML overhead;
            # w600k_r50 (174 MB ResNet-50) runs ~50x faster on CoreML/CUDA (~8.8 ms/face).
            det_providers = ["CUDAExecutionProvider", "CPUExecutionProvider"] if "CUDAExecutionProvider" in available else ["CPUExecutionProvider"]

            ort.set_default_logger_severity(3)
            sess_opts = ort.SessionOptions()
            sess_opts.log_severity_level = 3
            sess_opts.intra_op_num_threads = self.ort_intra_threads
            sess_opts.inter_op_num_threads = 1
            if self.ort_intra_threads <= 1:
                sess_opts.enable_cpu_mem_arena = False
                sess_opts.enable_mem_pattern = False
            try:
                self._det_sess = ort.InferenceSession(str(det_path), sess_options=sess_opts, providers=det_providers)
                self._rec_sess = ort.InferenceSession(str(rec_path), sess_options=sess_opts, providers=rec_providers)
            except Exception:
                self._det_sess = ort.InferenceSession(str(det_path), sess_options=sess_opts, providers=["CPUExecutionProvider"])
                self._rec_sess = ort.InferenceSession(str(rec_path), sess_options=sess_opts, providers=["CPUExecutionProvider"])

    def warmup(self) -> None:
        """Pre-compile ONNX/CoreML graphs at startup so first user scan starts immediately."""
        self._load()
        assert self._det_sess is not None and self._rec_sess is not None
        det_in = self._det_sess.get_inputs()[0].name
        rec_in = self._rec_sess.get_inputs()[0].name
        self._det_sess.run(None, {det_in: np.zeros((1, 3, self.det_size, self.det_size), dtype=np.float32)})
        self._rec_sess.run(None, {rec_in: np.zeros((1, 3, 112, 112), dtype=np.float32)})

    def _get_anchors(self, height: int, width: int, stride: int, num_anchors: int = 2) -> np.ndarray:
        key = (height, width, stride)
        cached = self._anchor_cache.get(key)
        if cached is not None:
            return cached
        centers = np.stack(np.mgrid[:height, :width][::-1], axis=-1).astype(np.float32)
        centers = (centers * stride).reshape((-1, 2))
        if num_anchors > 1:
            centers = np.stack([centers] * num_anchors, axis=1).reshape((-1, 2))
        self._anchor_cache[key] = centers
        return centers

    def detect_and_embed(
        self,
        raw_bytes: bytes,
        det_size: Optional[int] = None,
    ) -> list[tuple[float, np.ndarray, tuple[int, int, int, int]]]:
        """Detect all clear faces in an image and return [(score, embedding_512, bbox), ...]."""
        if not raw_bytes:
            return []
        rgb = decode_image_rgb(raw_bytes)
        if rgb is None:
            return []
        self._load()
        assert self._det_sess is not None and self._rec_sess is not None

        # Use configured fixed size (e.g. 640 locally on CoreML, 320 on low-CPU cloud).
        det_size = det_size if det_size in (320, 480, 640) else self.det_size

        h, w = rgb.shape[:2]
        scale = min(det_size / float(h), det_size / float(w))
        new_w, new_h = max(1, int(round(w * scale))), max(1, int(round(h * scale)))
        resized = cv2.resize(rgb, (new_w, new_h), interpolation=cv2.INTER_LINEAR)

        canvas = np.zeros((det_size, det_size, 3), dtype=np.uint8)
        canvas[:new_h, :new_w] = resized

        blob = (canvas.astype(np.float32) - 127.5) / 128.0
        blob = np.transpose(blob, (2, 0, 1))[None, ...]

        det_in = self._det_sess.get_inputs()[0].name
        outputs = self._det_sess.run(None, {det_in: blob})

        strides = (8, 16, 32)
        fmc = 3
        all_boxes: list[np.ndarray] = []
        all_scores: list[np.ndarray] = []
        all_kps: list[np.ndarray] = []

        for idx, stride in enumerate(strides):
            scores = outputs[idx].reshape(-1)
            bbox_preds = outputs[idx + fmc].reshape((-1, 4)) * stride
            kps_preds = outputs[idx + fmc * 2].reshape((-1, 10)) * stride

            fm_h, fm_w = det_size // stride, det_size // stride
            anchors = self._get_anchors(fm_h, fm_w, stride, num_anchors=2)

            keep_mask = np.where(scores >= self.min_det_score)[0]
            if keep_mask.size == 0:
                continue

            sel_scores = scores[keep_mask]
            sel_anchors = anchors[keep_mask]
            sel_bbox = bbox_preds[keep_mask]
            sel_kps = kps_preds[keep_mask]

            x1 = (sel_anchors[:, 0] - sel_bbox[:, 0]) / scale
            y1 = (sel_anchors[:, 1] - sel_bbox[:, 1]) / scale
            x2 = (sel_anchors[:, 0] + sel_bbox[:, 2]) / scale
            y2 = (sel_anchors[:, 1] + sel_bbox[:, 3]) / scale
            boxes = np.stack([x1, y1, x2, y2], axis=-1)

            kps = np.empty((sel_anchors.shape[0], 5, 2), dtype=np.float32)
            for k in range(5):
                kps[:, k, 0] = (sel_anchors[:, 0] + sel_kps[:, k * 2]) / scale
                kps[:, k, 1] = (sel_anchors[:, 1] + sel_kps[:, k * 2 + 1]) / scale

            all_boxes.append(boxes)
            all_scores.append(sel_scores)
            all_kps.append(kps)

        if not all_boxes:
            return []

        boxes_cat = np.vstack(all_boxes)
        scores_cat = np.concatenate(all_scores)
        kps_cat = np.vstack(all_kps)

        keep = _nms(boxes_cat, scores_cat, iou_thresh=0.4)
        rec_in = self._rec_sess.get_inputs()[0].name

        results: list[tuple[float, np.ndarray, tuple[int, int, int, int]]] = []
        for idx in keep:
            bx1, by1, bx2, by2 = boxes_cat[idx]
            bw, bh = bx2 - bx1, by2 - by1
            if bw < self.min_face_px or bh < self.min_face_px:
                continue
            aligned = _align_face_112(rgb, kps_cat[idx])
            face_blob = (aligned.astype(np.float32) - 127.5) / 127.5
            face_blob = np.transpose(face_blob, (2, 0, 1))[None, ...]
            emb = self._rec_sess.run(None, {rec_in: face_blob})[0][0]
            results.append((float(scores_cat[idx]), l2_normalize(emb), (int(bx1), int(by1), int(bx2), int(by2))))

        return results

    def encode_reference_selfies(self, selfie_bytes_list: list[bytes]) -> np.ndarray:
        """Extract and average L2-normalized embeddings from 1-3 user reference selfies."""
        if not selfie_bytes_list:
            raise NoFaceFoundError("Please upload at least one clear photo of your face.")

        collected: list[np.ndarray] = []
        for raw in selfie_bytes_list:
            faces = self.detect_and_embed(raw, det_size=640)
            if not faces:
                continue
            # Pick the most prominent face in the reference photo (area * score).
            best = max(
                faces,
                key=lambda item: max(1, (item[2][2] - item[2][0]) * (item[2][3] - item[2][1])) * item[0],
            )
            collected.append(best[1])

        if not collected:
            raise NoFaceFoundError(
                "Could not detect a clear face in your selfie. Please try a well-lit front-facing photo."
            )

        stacked = np.mean(np.vstack(collected), axis=0)
        return l2_normalize(stacked)
