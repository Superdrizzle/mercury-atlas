#!/usr/bin/env python3
"""Build the bundled "Sounds of Mars" clips for Ares Atlas.

Sources are public-domain NASA recordings downloaded from NASA's "Sounds from
Beyond" page (https://www.nasa.gov/sounds-from-beyond/) into SRC_DIR. Each clip
is trimmed, loudness-balanced with a static gain, encoded to mono MP3 (80 kbps)
and paired with a 72-bar RMS waveform for the app UI.

Requires ffmpeg with libmp3lame (set FFMPEG, or run inside a venv with
imageio-ffmpeg installed). Usage:

    FFMPEG=/path/to/ffmpeg SRC_DIR=/tmp/marsaudio2 python3 scripts/build_sounds.py
"""
import json
import math
import os
import subprocess
import sys
import wave

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
OUT_DIR = os.path.join(ROOT, "app", "src", "main", "assets", "sounds")
JS_OUT = os.path.join(ROOT, "app", "src", "main", "assets", "js", "audio.js")
SRC_DIR = os.environ.get("SRC_DIR", "/tmp/marsaudio2")
FFMPEG = os.environ.get("FFMPEG", "ffmpeg")
ANALYSIS_RATE = 16000
BARS = 72
BITRATE = "80k"

SUP = "NASA/JPL-Caltech/LANL/CNES/CNRS/ISAE-Supaéro"
SEIS = "NASA/JPL-Caltech/CNES/UKSA/Imperial College London/Oxford/ETH"

CLIPS = [
    dict(
        id="wind-sol1", src="scam-mic-sol001-run001.wav", start=0.0, end=20.0,
        title="First sound from Mars", place="Perseverance", placeId="perseverance",
        instrument="SuperCam mic (stowed)", when="Sol 1 · Feb 19, 2021",
        credit=SUP,
        desc="The first audio ever captured on Mars, recorded by SuperCam about 18 hours after landing while the microphone was still stowed on the rover's deck. The Jezero wind arrives muffled, like a seashell held to the ear.",
    ),
    dict(
        id="wind-sol4", src="scam-mic-sol004-run001.wav", start=0.0, end=40.0,
        title="Wind over Jezero", place="Perseverance", placeId="perseverance",
        instrument="SuperCam microphone", when="Sol 4 · Feb 22, 2021",
        credit=SUP,
        desc="Three days after landing, with the mast deployed, SuperCam recorded Jezero's thin wind far more clearly. Listen for a stronger gust around the 20-second mark; rover background noise has been removed.",
    ),
    dict(
        id="laser-sol12", src="scam-mic-sol012-run001.wav", start=0.0, end=10.8,
        title="Laser zaps on Máaz", place="Perseverance", placeId="perseverance",
        instrument="SuperCam microphone", when="Sol 12 · Mar 2, 2021",
        credit=SUP,
        desc="Thirty laser shots vaporising a rock target called Máaz from 3.1 m away — the first acoustic recording of SuperCam's zaps. Each crack carries clues to the rock's hardness.",
    ),
    dict(
        id="drive-sol16", src="filtered-highlights-sol16roverdrivehighlights.wav", start=0.0, end=85.0,
        title="Rover drive across Jezero", place="Perseverance", placeId="perseverance",
        instrument="EDL/chassis microphone", when="Sol 16 · Mar 7, 2021",
        credit="NASA/JPL-Caltech",
        desc="Perseverance's wheels rolling 27 m across Jezero, condensed by NASA engineers into highlights from the raw 16-minute chassis-microphone recording, with some noise filtered out.",
    ),
    dict(
        id="ingenuity", src="jpl-20210506-listen-to-nasas-ingenuity-helicopter-as-it-flies-on-mars.wav", start=15.0, end=105.0,
        title="Ingenuity heard in flight", place="Perseverance", placeId="perseverance",
        instrument="SuperCam mic · 84 Hz blade hum isolated", when="Sol 69 · Apr 30, 2021",
        credit=SUP,
        desc="Perseverance listens from 80 m away as Ingenuity makes its fourth flight. NASA isolated the 84 Hz hum of the blades above the wind — the first sounds of one spacecraft recorded by another on another planet.",
    ),
    dict(
        id="dust-devil", src="pia25657.wav", start=5.4, end=24.0,
        title="Dust devil passes over", place="Perseverance", placeId="perseverance",
        instrument="SuperCam microphone", when="Sol 215 · Sep 27, 2021",
        credit="NASA/JPL-Caltech/LANL/CNES/CNRS/INTA-CSIC/SSI/ISAE-Supaéro",
        desc="The first audio of a Martian dust devil, passing directly over Perseverance. A low whoosh and the patter of grains buffeting the rover as the vortex sweeps past.",
    ),
    dict(
        id="mic-sol2", src="sounds-from-mars-filters-out-rover-self-noise.wav", start=0.0, end=17.8,
        title="Wind behind rover noise", place="Perseverance", placeId="perseverance",
        instrument="Chassis mic · self-noise reduced", when="Sol 2 · Feb 20, 2021",
        credit="NASA/JPL-Caltech",
        desc="Recorded by the microphone on the rover's chassis on Sol 2. With Perseverance's own self-noise filtered down by NASA, the faint, low howl of the Martian wind comes through.",
    ),
    dict(
        id="quake-sol173", src="Quake-Sol-173.wav", start=0.0, end=46.5,
        title="Marsquake, magnitude 3.7", place="InSight", placeId="insight",
        instrument="SEIS seismometer · sped up", when="Sol 173 · May 22, 2019",
        credit=SEIS,
        desc="InSight's SEIS seismometer felt a magnitude 3.7 marsquake on Sol 173. Sped up and processed from seismic data so a vibration far below hearing becomes audible — headphones recommended.",
    ),
    dict(
        id="quake-sol235", src="Quake-Sol-235.wav", start=0.0, end=15.5,
        title="Marsquake, magnitude 3.3", place="InSight", placeId="insight",
        instrument="SEIS seismometer · sped up", when="Sol 235 · Jul 25, 2019",
        credit=SEIS,
        desc="A magnitude 3.3 marsquake on Sol 235, about two months after the M3.7 event. Another SEIS recording sped up into the audible range so we can hear the ground move.",
    ),
    dict(
        id="dinks-donks", src="Cropped-Dinks-and-Donks-sample.wav", start=0.0, end=40.0,
        title="Dinks and donks", place="InSight", placeId="insight",
        instrument="SEIS seismometer · after sundown", when="Sol 226 · Jul 16, 2019",
        credit=SEIS,
        desc="As the sun sets and SEIS cools, metal parts inside the seismometer contract and tick. Scientists call the pings “dinks and donks”; this excerpt opens with several clear ones.",
    ),
    dict(
        id="insight-wind", src="07-Mars_sound1a_20s_x100.wav", start=0.0, end=20.0,
        title="Wind over solar panels", place="InSight", placeId="insight",
        instrument="SEIS seismometer · raw, 100× speed", when="Dec 2018 · early mission",
        credit="NASA/JPL-Caltech/CNES/UKSA/Imperial College London/Oxford/ETH",
        desc="Raw seismometer data from InSight's first weeks on Mars: 10–15 mph wind vibrating the lander's solar panels, sped up 100 times so the low rumble becomes audible.",
    ),
    dict(
        id="insight-arm", src="20190819-Sol-98-SEIS-Spatialized-reflective.wav", start=4.5, end=52.5,
        title="InSight's robotic arm", place="InSight", placeId="insight",
        instrument="InSight robotic arm & SEIS", when="Sol 98 · Mar 6, 2019",
        credit=SEIS,
        desc="Excerpt from Sol 98: InSight's robotic arm and camera scan the surface at Elysium Planitia, with wind gusts and faint “dinks” from inside SEIS in the background.",
    ),
]


def decode(path, start=None, end=None):
    """Decode any audio file to mono 16 kHz float32 via ffmpeg."""
    cmd = [FFMPEG, "-hide_banner", "-loglevel", "error", "-i", path]
    if start is not None:
        cmd = [FFMPEG, "-hide_banner", "-loglevel", "error", "-ss", str(start), "-to", str(end), "-i", path]
    cmd += ["-vn", "-ac", "1", "-ar", str(ANALYSIS_RATE), "-f", "s16le", "-"]
    raw = subprocess.run(cmd, check=True, stdout=subprocess.PIPE).stdout
    return np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0


def db(x):
    return 20.0 * math.log10(max(float(x), 1e-9))


def peaks_for(samples, bars=BARS):
    n = len(samples)
    out = []
    for i in range(bars):
        a, b = int(i * n / bars), max(int((i + 1) * n / bars), int(i * n / bars) + 1)
        seg = samples[a:b]
        out.append(float(np.sqrt(np.mean(seg * seg))) if len(seg) else 0.0)
    arr = np.array(out)
    top = float(arr.max()) or 1.0
    shaped = np.clip((arr / top) ** 0.6 * 100.0, 6, 100)
    return [int(round(v)) for v in shaped]


def encode(src_path, out_path, start, end, gain_db):
    af = "volume=%.2fdB" % gain_db
    cmd = [
        FFMPEG, "-hide_banner", "-loglevel", "error", "-y",
        "-ss", "%.3f" % start, "-to", "%.3f" % end, "-i", src_path,
        "-vn", "-ac", "1", "-ar", "44100", "-af", af,
        "-c:a", "libmp3lame", "-b:a", BITRATE, "-map_metadata", "-1",
        "-id3v2_version", "0", "-write_xing", "1", out_path,
    ]
    subprocess.run(cmd, check=True)


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    js_sounds = []
    total_bytes = 0
    total_dur = 0.0
    for c in CLIPS:
        src_path = os.path.join(SRC_DIR, c["src"])
        if not os.path.exists(src_path):
            print("MISSING source:", src_path, file=sys.stderr)
            sys.exit(1)
        samples = decode(src_path, c["start"], c["end"])
        rms, peak = float(np.sqrt(np.mean(samples ** 2))), float(np.max(np.abs(samples)))
        rms_db, peak_db = db(rms), db(peak)
        # Static gain toward -20 dBFS RMS, never letting peaks exceed -2 dBFS
        # (leaves headroom for MP3 decoding overshoot).
        gain_db = min(-2.0 - peak_db, -20.0 - rms_db)
        gain_db = max(-9.0, min(24.0, gain_db))
        out_name = "%02d-%s.mp3" % (len(js_sounds) + 1, c["id"])
        out_path = os.path.join(OUT_DIR, out_name)
        encode(src_path, out_path, c["start"], c["end"], gain_db)
        dur = len(samples) / ANALYSIS_RATE
        total_bytes += os.path.getsize(out_path)
        total_dur += dur
        js_sounds.append({
            "id": c["id"],
            "title": c["title"],
            "place": c["place"],
            "placeId": c["placeId"],
            "instrument": c["instrument"],
            "when": c["when"],
            "credit": c["credit"],
            "desc": c["desc"],
            "src": "sounds/" + out_name,
            "duration": round(dur, 1),
            "peaks": peaks_for(samples),
        })
        print("%-14s %6.1fs  rms %6.1f  peak %6.1f  gain %+5.1f dB  %5.1f KB" % (
            c["id"], dur, rms_db, peak_db, gain_db, os.path.getsize(out_path) / 1024.0), flush=True)

    header = (
        "/* Ares Atlas — Sounds of Mars.\n"
        " * GENERATED by scripts/build_sounds.py from public-domain NASA recordings\n"
        " * (NASA/JPL-Caltech, via https://www.nasa.gov/sounds-from-beyond/).\n"
        " * Do not edit by hand; edit the clip list in the build script instead.\n"
        " */\n"
    )
    body = "window.MARS_SOUNDS = " + json.dumps(js_sounds, ensure_ascii=False, indent=2) + ";\n"
    with open(JS_OUT, "w", encoding="utf-8") as f:
        f.write(header + body)
    print("TOTAL clips=%d duration=%.1fs (%.1f min) size=%.2f MB -> %s" % (
        len(js_sounds), total_dur, total_dur / 60.0, total_bytes / 1e6, JS_OUT))


if __name__ == "__main__":
    main()
