import librosa
import numpy as np

y, sr = librosa.load("ref_audio/ref.mp3", sr=None, mono=True)
duration = len(y) / sr
print(f"Sample rate: {sr} Hz, duration: {duration:.1f}s")

# Pitch (F0) tracking via pyin
f0, voiced_flag, voiced_prob = librosa.pyin(
    y, fmin=librosa.note_to_hz('C2'), fmax=librosa.note_to_hz('C6'), sr=sr
)
f0_voiced = f0[voiced_flag]
if len(f0_voiced) > 0:
    print(f"F0 mean: {np.nanmean(f0_voiced):.1f} Hz")
    print(f"F0 median: {np.nanmedian(f0_voiced):.1f} Hz")
    print(f"F0 std: {np.nanstd(f0_voiced):.1f} Hz")
    print(f"F0 range: {np.nanmin(f0_voiced):.1f} - {np.nanmax(f0_voiced):.1f} Hz")

# Spectral centroid (brightness)
cent = librosa.feature.spectral_centroid(y=y, sr=sr)
print(f"Spectral centroid mean: {np.mean(cent):.1f} Hz")

# Spectral bandwidth
bw = librosa.feature.spectral_bandwidth(y=y, sr=sr)
print(f"Spectral bandwidth mean: {np.mean(bw):.1f} Hz")

# RMS energy / dynamics
rms = librosa.feature.rms(y=y)
print(f"RMS mean: {np.mean(rms):.4f}, std: {np.std(rms):.4f}")

# Tempo / speaking rate proxy via onset detection
onset_env = librosa.onset.onset_strength(y=y, sr=sr)
tempo, _ = librosa.beat.beat_track(onset_envelope=onset_env, sr=sr)
print(f"Estimated rhythmic tempo: {tempo}")

# Zero crossing rate (roughness/noisiness indicator)
zcr = librosa.feature.zero_crossing_rate(y)
print(f"Zero crossing rate mean: {np.mean(zcr):.4f}")
