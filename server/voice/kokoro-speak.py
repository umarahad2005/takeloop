# TakeLoop: one voice-over with Kokoro (server/voice/providers.js starts it with the Python that has the kokoro package).
# Arguments: <text file> <voice, e.g. af_heart> <speed, e.g. 1.03> <output .wav>. Reads only the text file the hub wrote
# and writes only the given WAV (24 kHz mono 16-bit); it never runs anything else.
import sys
import wave


def main():
    text_file, voice, speed, out = sys.argv[1], sys.argv[2], float(sys.argv[3]), sys.argv[4]
    import numpy as np
    from kokoro import KPipeline
    with open(text_file, encoding="utf-8") as f:
        text = f.read()
    pipe = KPipeline(lang_code=voice[0])
    parts = []
    for _, _, audio in pipe(text, voice=voice, speed=speed):
        a = audio.numpy() if hasattr(audio, "numpy") else np.asarray(audio)
        parts.append(a.astype(np.float32).reshape(-1))
    if not parts:
        sys.stderr.write("Kokoro produced no audio\n")
        sys.exit(2)
    pcm = (np.clip(np.concatenate(parts), -1.0, 1.0) * 32767).astype(np.int16)
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(24000)
        w.writeframes(pcm.tobytes())


if __name__ == "__main__":
    main()
