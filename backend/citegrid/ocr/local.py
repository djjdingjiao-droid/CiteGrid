"""One lazy, CPU-only OCR process per workspace, with no runtime download path."""

from __future__ import annotations

import asyncio
import hashlib
import multiprocessing as mp
import os
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from importlib.util import find_spec
from pathlib import Path
from typing import Callable

from citegrid.schemas import CiteGridError

# The dictionary is embedded in the recognition model. Verify before allowing
# RapidOCR to initialise, as its default fallback would fetch missing assets.
MODELS = {
    "Det": (
        "PP-OCRv6_det_small.onnx",
        9929594,
        "090f04abcd9d9a7498bc4ebf677e4cb9bdce1fe4197ddb7e529f1ef44e1ff94f",
    ),
    "Rec": (
        "PP-OCRv6_rec_small.onnx",
        21234383,
        "6f327246b50388f3c176ae304bd95767ea6dc0c9ae92153ef8cbe210b3c14884",
    ),
    "Cls": (
        "ch_ppocr_mobile_v2.0_cls_mobile.onnx",
        585532,
        "e47acedf663230f8863ff1ab0e64dd2d82b838fceb5957146dab185a89d6215c",
    ),
}
UNAVAILABLE = "本地文字识别不可用，请检查 RapidOCR 包内模型和 ONNX Runtime 安装后重试"


def resources(check=False):
    try:
        if not all(find_spec(name) for name in ("rapidocr", "onnxruntime", "cv2", "numpy")):
            return {}
        base = Path(find_spec("rapidocr").origin).parent / "models"
        params = {}
        for key, (name, size, digest) in MODELS.items():
            path = base / name
            if (
                path.stat().st_size != size
                or check
                and hashlib.sha256(path.read_bytes()).hexdigest() != digest
            ):
                return {}
            params[key + ".model_path"] = str(path)
        return params
    except (ImportError, AttributeError, ValueError, OSError, TypeError):
        return {}


def _offline(event, args):
    if event in ("socket.connect", "socket.getaddrinfo", "socket.sendto"):
        raise PermissionError("Local recognition is offline")


def _engine():
    params = resources(check=True)
    if not params:
        raise FileNotFoundError("Bundled OCR models not available")
    # The runtime can initialise its telemetry device ID at module import.
    # Set this only in the OCR child before any inference library is loaded.
    os.environ["ORT_DISABLE_TELEMETRY"] = "1"
    import cv2
    import onnxruntime

    onnxruntime.disable_telemetry_events()
    from rapidocr import RapidOCR

    cv2.setNumThreads(1)
    return RapidOCR(
        params={
            **params,
            "Global.log_level": "error",
            "EngineConfig.onnxruntime.intra_op_num_threads": 3,
            "EngineConfig.onnxruntime.inter_op_num_threads": 1,
            # Bound the longer side even for a single narrow column or a text strip.
            "Det.limit_type": "max",
            "Det.limit_side_len": 1600,
        }
    )


def _lines(engine, image):
    # EXIF and explicit page rotations have already been applied. Classifying
    # each short numeric box independently can rotate 0007 into L000.
    output = engine(image, return_word_box=True, use_cls=False)
    if not output.txts:
        return []
    results = []
    for i, (text, score, quad) in enumerate(zip(output.txts, output.scores, output.boxes, strict=True)):
        words = output.word_results[i] if output.word_results and i < len(output.word_results) else ()
        results.append(
            dict(
                text=text,
                score=float(score),
                quad=quad.tolist(),
                words=[dict(text=t, score=float(s), quad=q) for t, s, q in words],
            )
        )
    return results


def _worker(pipe):
    sys.addaudithook(_offline)
    engine = None
    try:
        while True:
            image = pipe.recv()
            if image is None:
                break
            try:
                if engine is None:
                    engine = _engine()
                pipe.send(("ok", _lines(engine, image)))
            except Exception:
                # Never forward stack traces, image content or local paths.
                pipe.send(("error", None))
                break
    except (EOFError, OSError, KeyboardInterrupt):
        pass
    finally:
        pipe.close()


class LocalOCR:
    def __init__(self):
        self.executor = ThreadPoolExecutor(1, thread_name_prefix="citegrid-ocr")
        self.process = self.pipe = None
        self.started = False
        self.stopping = threading.Event()
        self.calls = 0
        self.unavailable = False

    def _reset(self):
        if self.pipe is not None:
            self.pipe.close()
            self.pipe = None
        if self.process is not None:
            if self.process.is_alive():
                self.process.terminate()
            self.process.join(2)
            if self.process.is_alive():
                self.process.kill()
                self.process.join()
            self.process.close()
            self.process = None

    def _run(self, image, cancelled, timeout):
        import time

        if cancelled() or self.stopping.is_set():
            raise asyncio.CancelledError
        try:
            if self.process is None or not self.process.is_alive():
                self._reset()
                ctx = mp.get_context("spawn")
                self.pipe, other = ctx.Pipe()
                self.process = ctx.Process(target=_worker, args=(other,), name="citegrid-ocr", daemon=True)
                self.process.start()
                other.close()
                self.started = True
            self.calls += 1
            deadline = time.monotonic() + timeout
            self.pipe.send(image)
            while not self.pipe.poll(0.1):
                if self.stopping.is_set() or cancelled():
                    self._reset()
                    raise asyncio.CancelledError
                if time.monotonic() >= deadline:
                    self._reset()
                    raise CiteGridError(504, "OCR_TIMEOUT", "本地识别超时，可缩小范围重试")
            status, data = self.pipe.recv()
            if status == "ok":
                self.unavailable = False
                return data
        except (OSError, EOFError, RuntimeError):
            pass
        self._reset()
        self.unavailable = True
        raise CiteGridError(503, "OCR_UNAVAILABLE", UNAVAILABLE)

    async def recognize(
        self, image: bytes, language="auto", *, cancelled: Callable = lambda: False, timeout=90
    ):
        return await asyncio.get_running_loop().run_in_executor(
            self.executor, self._run, image, cancelled, timeout
        )

    def close(self):
        self.stopping.set()
        self.executor.shutdown(wait=True, cancel_futures=True)
        self._reset()
