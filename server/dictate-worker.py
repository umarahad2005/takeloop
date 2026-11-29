# TakeLoop dictation worker (server/dictate.js starts it with the Python that has faster-whisper).
# One JSON request per stdin line, one JSON answer per stdout line. The model stays loaded between notes;
# the hub closes stdin after a few idle minutes and the worker ends. It reads only the WAV paths the hub gives it
# (16 kHz mono files the hub converted into its own data folder) and never runs anything else.
import json
import sys
import time

proto = sys.stdout          # the protocol channel; library prints go to stderr so they cannot break a JSON line
sys.stdout = sys.stderr


def load_wav(path):
    # the hub's WAV is already 16 kHz mono 16-bit: read it here instead of through faster-whisper's PyAV decoder
    # (some PyAV releases break that decoder: "open() got an unexpected keyword argument 'metadata_errors'")
    import wave
    import numpy as np
    with wave.open(path, "rb") as w:
        if w.getnchannels() != 1 or w.getsampwidth() != 2 or w.getframerate() != 16000:
            return path
        data = w.readframes(w.getnframes())
    return np.frombuffer(data, dtype=np.int16).astype(np.float32) / 32768.0


def answer(obj):
    proto.write(json.dumps(obj) + "\n")   # ensure_ascii (default): Urdu and other scripts survive any console code page
    proto.flush()


def main():
    models = {}
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except ValueError:
            continue
        rid = req.get("id")
        t0 = time.time()
        try:
            from faster_whisper import WhisperModel
            key = (str(req.get("model") or "small"), str(req.get("device") or "cpu"), str(req.get("compute_type") or "int8"))
            model = models.get(key)
            loaded = False
            if model is None:
                while len(models) >= 2:   # the note's model and the live-text model; the oldest other one goes
                    models.pop(next(iter(models)))
                model = WhisperModel(key[0], device=key[1], compute_type=key[2])
                models[key] = model
                loaded = True
            if req.get("op") == "load":
                answer({"id": rid, "ok": True, "loaded": loaded, "ms": int((time.time() - t0) * 1000)})
                continue
            words = bool(req.get("words"))       # word timings (voice-over alignment, server/voice): word_timestamps=True
            segments, info = model.transcribe(
                load_wav(req["wav"]),
                language=req.get("language") or None,
                task="translate" if req.get("task") == "translate" else "transcribe",
                beam_size=int(req.get("beam") or 5),
                vad_filter=not words,               # silence gives no text instead of an invented "Thank you." (a voice-over keeps its real times)
                condition_on_previous_text=False,
                word_timestamps=words,
            )
            segs, ws = [], []
            for s in segments:
                segs.append({"start": round(float(s.start), 3), "end": round(float(s.end), 3), "text": s.text.strip()})
                if words:
                    for w in (s.words or []):
                        ws.append({"w": w.word.strip(), "start": round(float(w.start), 3), "end": round(float(w.end), 3), "p": round(float(w.probability or 0), 3)})
            text = " ".join(x["text"] for x in segs).strip()
            out = {"id": rid, "ok": True, "text": text, "segments": segs, "language": info.language,
                   "probability": round(float(info.language_probability or 0), 3), "duration": round(float(info.duration or 0), 2),
                   "loaded": loaded, "ms": int((time.time() - t0) * 1000)}
            if words:
                out["words"] = [w for w in ws if w["w"]]
            answer(out)
            # a model loaded only for this request (a voice-over alignment with another model): dropped again, so it never
            # stays in memory beside the note's model until the idle timeout
            if loaded and req.get("keep") is False:
                models.pop(key, None)
                model = None
                import gc
                gc.collect()
        except Exception as e:  # noqa: BLE001 - every failure goes back to the hub as text
            answer({"id": rid, "ok": False, "error": (type(e).__name__ + ": " + str(e))[:600]})


if __name__ == "__main__":
    main()
