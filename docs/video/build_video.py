#!/usr/bin/env python3
"""Builds the video from the frames, and the voice-over as a separate file.

Needs ffmpeg and (for the voice) macOS `say`. Run from this folder: python3 build_video.py
Output (folder render/): screenshot-insights.mp4 (no sound), voiceover.m4a, voiceover.txt, voiceover.json (text and timing) and
screenshot-insights-with-voice.mp4 (both together, to check the timing).
"""
import os, subprocess, tempfile, json

VOICE = os.environ.get("VOICE", "Samantha")
RATE = os.environ.get("RATE", "185")  # words per minute
FADE = 0.5  # cross-fade between frames, seconds
LEAD = 0.3  # the voice starts a little after the frame appears
TAIL = 0.7  # a pause after the voice before the next frame
OUT = "render"
W, H = 1920, 1080

# (frame, voice-over)
SEGMENTS = [
    ("intro1-title.png", "Similar Issue Finder is a Jira app that finds issues by what is written on their document scans and screenshots."),
    ("intro2-ticket.png", "A customer sends an invoice, and support attaches the scan to a ticket and saves it with the title see attached and the description please process. Jira keeps the title, the description and the file name, but everything written on the page, like cloud hosting, the amounts and the dates, is only pixels, so Jira does not store it as text."),
    ("intro3-pain.png", "Weeks later, finance asks whether we already paid for cloud hosting. A Jira search for cloud hosting payment finds nothing, because those words are not in any ticket, so the support agent opens a new ticket, finance handles a similar request once more, and the same document goes round in circles."),
    ("intro4-solution.png", "Similar Issue Finder reads the text inside the scan with OCR and stores it in a search index. One search looks in Jira first, at the title and the description, and then in the documents and screenshots, by words and by meaning, so cloud hosting payment finds the invoice even if those exact words are not written on it. The result is one ranked list where a match in the ticket text ranks higher, and you only see issues you can open."),
    ("intro5-rovo.png", "And you do not have to ask support. You can ask Rovo directly whether we already paid for cloud hosting, and the agent searches the tickets and the documents and answers with a short list of issues you are allowed to see, with links. The same works in Rovo Studio, and from any MCP client, like your IDE."),
    ("frame5.png", "Under the hood, Tesseract reads the text of every scan, MiniLM turns it into vectors, and Forge SQL stores and searches them. The search page, Rovo and MCP all use the same search, which also asks Jira as the user, and everything runs inside Atlassian, with no external AI."),
    ("intro1-title.png", "Similar Issue Finder. Stop triaging the same problem twice."),
]


def run(*cmd):
    subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def seconds(path):
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "json", path],
                         check=True, capture_output=True, text=True).stdout
    return float(json.loads(out)["format"]["duration"])


def main():
    os.makedirs(OUT, exist_ok=True)
    tmp = tempfile.mkdtemp()
    voices, durations, spoken = [], [], []
    for i, (_, text) in enumerate(SEGMENTS):
        aiff = os.path.join(tmp, f"v{i}.aiff")
        run("say", "-v", VOICE, "-r", RATE, "-o", aiff, text)
        voices.append(aiff)
        spoken.append(seconds(aiff))
        durations.append(max(LEAD + seconds(aiff) + TAIL, 2.5) + FADE)  # + FADE: the next one fades in over the end

    # video: every frame fitted into 1920x1080 on white, cross-faded
    cmd = ["ffmpeg", "-y"]
    for (frame, _), d in zip(SEGMENTS, durations):
        cmd += ["-loop", "1", "-framerate", "30", "-t", f"{d:.3f}", "-i", frame]
    filters = []
    for i in range(len(SEGMENTS)):
        filters.append(f"[{i}:v]scale={W}:{H}:force_original_aspect_ratio=decrease,"
                       f"pad={W}:{H}:(ow-iw)/2:(oh-ih)/2:color=white,format=yuv420p,setsar=1[s{i}]")
    starts, t, last = [], 0.0, "s0"
    for i in range(1, len(SEGMENTS)):
        t += durations[i - 1] - FADE
        starts.append(t)
        # the fade starts at the end of the previous clip minus the fade, and the next frame is
        # fully visible FADE seconds later
        filters.append(f"[{last}][s{i}]xfade=transition=fade:duration={FADE}:offset={t:.3f}[x{i}]")
        last = f"x{i}"
    video = os.path.join(OUT, "screenshot-insights.mp4")
    cmd += ["-filter_complex", ";".join(filters), "-map", f"[{last}]", "-r", "30",
            "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart", video]
    run(*cmd)
    total = seconds(video)

    # voice-over: every sentence at the time its frame is fully visible, one file
    begins = [0.0] + [s + FADE for s in starts]  # when each frame is fully visible
    cmd = ["ffmpeg", "-y"]
    for aiff in voices:
        cmd += ["-i", aiff]
    parts = []
    for i in range(len(voices)):
        ms = int((begins[i] + LEAD) * 1000)
        parts.append(f"[{i}:a]aresample=44100,aformat=channel_layouts=mono,adelay={ms}|{ms}[a{i}]")
    mix = "".join(f"[a{i}]" for i in range(len(voices)))
    filt = ";".join(parts) + f";{mix}amix=inputs={len(voices)}:normalize=0,apad=whole_dur={total:.3f}[out]"
    audio = os.path.join(OUT, "voiceover.m4a")
    cmd += ["-filter_complex", filt, "-map", "[out]", "-t", f"{total:.3f}", "-c:a", "aac", "-b:a", "192k", audio]
    run(*cmd)

    ends = [b - FADE for b in begins[1:]] + [total]  # the frame stays until the next one has faded in
    segments = []
    for i, (frame, text) in enumerate(SEGMENTS):
        speech_start = begins[i] + LEAD
        segments.append({
            "index": i + 1,
            "frame": frame,
            "text": text,
            "words": len(text.split()),
            "speechStart": round(speech_start, 2),
            "speechEnd": round(speech_start + spoken[i], 2),
            "speechSeconds": round(spoken[i], 2),
            "frameStart": round(begins[i], 2),
            "frameEnd": round(ends[i], 2),
        })
    with open(os.path.join(OUT, "voiceover.json"), "w") as f:
        json.dump({"voice": VOICE, "wordsPerMinute": int(RATE), "totalSeconds": round(total, 2),
                   "speechSeconds": round(sum(spoken), 2), "segments": segments}, f, indent=2, ensure_ascii=False)

    with open(os.path.join(OUT, "voiceover.txt"), "w") as f:
        for i, ((frame, text), b) in enumerate(zip(SEGMENTS, begins)):
            f.write(f"[{int(b // 60)}:{int(b % 60):02d}] {frame}\n{text}\n\n")

    run("ffmpeg", "-y", "-i", video, "-i", audio, "-c:v", "copy", "-c:a", "copy", "-shortest",
        os.path.join(OUT, "screenshot-insights-with-voice.mp4"))
    print(f"video {total:.1f}s")


if __name__ == "__main__":
    main()
