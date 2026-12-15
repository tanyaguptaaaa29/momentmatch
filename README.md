# MomentMatch — Event & Wedding Photo Finder

Find your photos inside massive wedding, engagement, or birthday Google Drive folders in seconds — with **no 100-photo limit** and high-accuracy face matching (**InsightFace SCRFD + ArcFace**).

## Project Structure

```
event-photo-finder/
├── backend/                 # Python FastAPI + InsightFace + Google Drive Scanner
│   ├── app/
│   │   ├── main.py          # FastAPI API routes & job orchestration
│   │   ├── config.py        # Environment settings & sensitivity thresholds
│   │   ├── drive_client.py  # Recursive Google Drive v3 folder & thumbnail scanner
│   │   ├── face_engine.py   # InsightFace (SCRFD + ArcFace) detector & 512-d matcher
│   │   ├── store.py         # SQLite metadata + NumPy vector index with TTL expiry
│   │   └── models.py        # Pydantic request/response schemas
│   ├── tests/
│   │   └── test_api.py      # End-to-end backend tests
│   ├── .env.example
│   └── requirements.txt
└── mobile/                  # React Native + Expo cross-platform app (iOS, Android, Web)
    ├── App.tsx              # Main navigation & state
    ├── src/
    │   ├── api/client.ts    # Backend API client
    │   ├── screens/         # HomeScreen, ScanProgressScreen, GalleryScreen
    │   └── components/      # SensitivitySelector, PhotoCard, MatchSummary
    ├── app.json
    ├── package.json
    └── tsconfig.json
```

## Quick Start

### 1. Backend
```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
# Add your GOOGLE_DRIVE_API_KEY in .env (or pass an OAuth access token from the app)
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

### 2. Mobile App (Expo)
```bash
cd mobile
npm install
npx expo start
```
Open in **Expo Go** on your phone (Android/iOS) or press `w` for mobile web.
