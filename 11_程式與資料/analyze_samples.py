import librosa
import numpy as np
import glob

for f in sorted(glob.glob("voice_samples/edge_*.mp3")):
    y, sr = librosa.load(f, sr=None, mono=True)
    f0, voiced_flag, _ = librosa.pyin(y, fmin=librosa.note_to_hz('C2'), fmax=librosa.note_to_hz('C6'), sr=sr)
    f0v = f0[voiced_flag]
    cent = librosa.feature.spectral_centroid(y=y, sr=sr)
    if len(f0v) > 0:
        print(f"{f}: F0 median={np.nanmedian(f0v):.1f}Hz, centroid={np.mean(cent):.0f}Hz")
