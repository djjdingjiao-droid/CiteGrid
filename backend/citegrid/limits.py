"""Resource ceilings advertised by /api/v2/capabilities (bytes unless noted)."""

MAX_PAGES = 300
MAX_FRAME_PIXELS = 40_000_000
MAX_EDGE_PX = 50_000
MAX_RENDER_PIXELS = 12_000_000
MAX_SESSION_BYTES = 2 * 1024**3
MAX_QUEUE = 32
MAX_CANDIDATES = 64
MAX_CANDIDATE_BYTES = 256 * 1024**2
JOB_TIMEOUT_S = 900
CANDIDATE_TTL_S = 900
MAX_EXPORT_ROWS = 100_000
MAX_OCR_RESPONSE_BYTES = 8 * 1024**2
MAX_REMOTE_TILES = 300
OCR_CONSENT_SECONDS = 300


def limits(upload_bytes: int):
    values = {k.lower(): v for k, v in globals().items() if k.isupper() and isinstance(v, int)}
    return dict(values, max_upload_bytes=upload_bytes)
