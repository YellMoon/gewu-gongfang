"""Codex-assisted lecture cuts. Time values are always seconds in the original MP4.

python -B -X utf8 scripts/study_video.py inspect lecture.mp4
python -B -X utf8 scripts/study_video.py sheet lecture.mp4 review.jpg --start 10 --end 20
python -B -X utf8 scripts/study_video.py sheet lecture.mp4 cuts.jpg --times 10 75.5 190
python -B -X utf8 scripts/study_video.py listen lecture.mp4 review.mp3 --start 8 --end 22
python -B -X utf8 scripts/study_video.py split lecture.mp4 cuts.json --out lesson [--apply]

{"sourceSha256":"<from inspect>","clips":[
  {"label":"例1","ranges":[[0,15],[17,30]]},
  {"label":"T41","ranges":[[31,60]],"freezeAt":58}
]}
Only keep reviewed spans. freezeAt holds the last picture without cutting the voice.
A long silence or scroll by itself is never permission to discard an explanation.
"""
import argparse
import hashlib
import io
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from contextlib import contextmanager

HIDDEN = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def engine():
    binary = os.environ.get("GEWU_FFMPEG") or shutil.which("ffmpeg")
    if not binary:
        binary = Path(__file__).resolve().parents[2] / "视频拆分工具/.build/ffmpeg.exe"
        if not binary.is_file():
            binary = Path("D:/视频拆分工具/.build/ffmpeg.exe")
    if not Path(binary).is_file():
        raise ValueError("找不到 FFmpeg，请用环境变量 GEWU_FFMPEG 指定可执行文件。")
    return str(binary)


def ffmpeg(*args):
    return [engine(), "-nostdin", "-hide_banner", "-nostats", "-xerror", *map(str, args)]


def capture(*args):
    run = subprocess.run(ffmpeg("-v", "error", *args), capture_output=True, creationflags=HIDDEN)
    if run.returncode:
        raise ValueError("FFmpeg 处理失败\n" + run.stderr[-800:].decode("utf-8", "replace"))
    return run.stdout


def stream(args, consume):
    # Keep only the tail on error, never the whole progress/detection log.
    with subprocess.Popen(ffmpeg(*args), stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.STDOUT, text=True, encoding="utf-8",
                          errors="replace", creationflags=HIDDEN) as proc:
        tail = ""
        try:
            for line in proc.stdout:
                tail = (tail + line)[-800:]
                consume(line)
            if proc.wait():
                raise ValueError("FFmpeg 处理失败\n" + tail.strip())
        finally:
            if proc.poll() is None:
                proc.kill()


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as data:
        for block in iter(lambda: data.read(2**20), b""):
            digest.update(block)
    return digest.hexdigest()


def identity(path):
    stat = path.stat()
    return stat.st_ino, stat.st_size, stat.st_mtime_ns


def probe(path):
    # This installation of the video editor bundles ffmpeg without ffprobe.
    if not path.is_file() or path.suffix.lower() != ".mp4":
        raise ValueError("请选择本机 MP4 文件。")
    result = subprocess.run(ffmpeg("-i", path), capture_output=True, creationflags=HIDDEN)
    info = result.stderr.decode("utf-8", "replace")
    duration = re.search(r"Duration: (\d+):(\d+):([\d.]+)", info)
    video = re.search(r"Stream #0:\d+[^\n]*Video: [^\n]*? ([\d.]+) fps", info)
    tracks = [line for line in info.splitlines() if re.search(r"Stream #0:\d+.*Audio:", line)]
    if not duration or not video or not 0 < float(video[1]) <= 240 or not tracks:
        raise ValueError("需要有画面、帧率及讲解音轨的 MP4 文件。")
    audio = next((line for line in tracks if "(default)" in line), tracks[0])
    return dict(duration=int(duration[1])*3600 + int(duration[2])*60 + float(duration[3]),
                fps=float(video[1]), audio=int(re.search(r"Stream #0:(\d+)", audio)[1]))


def window(start, end, duration):
    end = duration if end is None else end
    if not 0 <= start < end <= duration + 0.001:
        raise ValueError("取样时间须在原片范围内。")
    return start, end


def inspect(source, info, start=0, end=None):
    """Rank transitions for human/agent review. Never silently assign question IDs."""
    start, end = window(start, end, info["duration"])
    stat = identity(source)
    if end - start > 7200:
        raise ValueError("长视频请用 --start 和 --end 分段查看，每次最多两小时。")
    scenes, pauses = [], []
    scene_time = None

    def events(line):
        nonlocal scene_time
        if match := re.search(r"pts_time:([\d.]+)", line):
            scene_time = round(start + float(match[1]), 3)
        elif match := re.search(r"lavfi.scene_score=([\d.]+)", line):
            if scene_time is not None:
                scenes.append((round(float(match[1]), 3), scene_time))
        elif match := re.search(r"silence_end: ([\d.]+) \| silence_duration: ([\d.]+)", line):
            finish = start + float(match[1])
            pauses.append([round(finish - float(match[2]), 3), round(finish, 3)])

    stream(["-ss", start, "-t", end-start, "-i", source, "-map", "0:V:0",
            "-map", f"0:{info['audio']}", "-vf",
            "fps=3,scale=320:-2,select='gt(scene,0.035)',metadata=print:key=lavfi.scene_score",
            "-af", "silencedetect=n=-44dB:d=0.4", "-f", "null", "-"], events)
    # Collapse repeated scroll frames around a single transition.
    strongest = []
    for score, point in sorted(scenes, reverse=True):
        if any(abs(point-p["at"]) < 3 for p in strongest):
            continue
        near = min(pauses, key=lambda p: max(p[0]-point, point-p[1], 0), default=None)
        candidate = {"at": point, "score": score}
        if near and near[0] - 3 <= point <= near[1] + 3:
            candidate["nearSilence"] = near
        strongest.append(candidate)
        if len(strongest) >= 48:
            break
    pauses.sort(key=lambda p: p[1]-p[0], reverse=True)
    digest = sha256(source)
    if stat != identity(source):
        raise ValueError("检查期间原片发生变化，请重新分析。")
    return dict(sourceSha256=digest, **info, window=[start, end],
                changes=sorted(strongest, key=lambda p: p["at"]), longestSilences=sorted(pauses[:16]))


def check_space(folder, incoming=0):
    disk = shutil.disk_usage(folder)
    reserve = min(2*1024**3, max(128*1024**2, disk.total // 100))
    if disk.free < incoming + reserve:
        raise ValueError("剩余空间不足，已暂停。请保留已有成片，释放空间后重跑。")


def preview(source, info, args):
    start, end = window(args.start, args.end, info["duration"])
    target = args.target.absolute()
    listen = args.action == "listen"
    if target.suffix.lower() != (".mp3" if listen else ".jpg"):
        raise ValueError("试听文件使用 .mp3，画面预览使用 .jpg。")
    if os.path.lexists(target):
        raise FileExistsError(f"预览文件已存在，未覆盖 {target.name}。")
    check_space(target.parent, 4*1024**2)
    if listen:
        if end-start > 60:
            raise ValueError("每次试听最多 60 秒。")
        data = capture("-ss", start, "-t", end-start, "-i", source, "-map", f"0:{info['audio']}",
                       "-map_metadata", "-1", "-ac", 1, "-ar", 16000, "-b:a", "48k",
                       "-f", "mp3", "pipe:1")
    else:
        from PIL import Image, ImageDraw, ImageFont
        count = len(args.times) if args.times else args.count
        if not 1 <= count <= 24:
            raise ValueError("每张预览图可取 1 至 24 帧。")
        points = args.times or [start + (i+0.5)*(end-start)/count for i in range(count)]
        if any(not start <= point < end for point in points):
            raise ValueError("采样点超出取样范围。")
        cols = min(3, count)
        width = 1440 // cols
        height = width*9//16
        canvas = Image.new("RGB", (cols*width, (height+22)*math.ceil(count/cols)), "#172035")
        draw = ImageDraw.Draw(canvas)
        font = ImageFont.load_default(size=16)
        for i, point in enumerate(points):
            lead = min(point, max(0.5, 1/info["fps"]))
            data = capture("-ss", point-lead, "-i", source, "-map", "0:V:0",
                           "-vf", f"setpts=PTS-{lead}/TB,tpad=stop_mode=clone:stop_duration=1,"
                           f"fps={info['fps']}:start_time=0:round=up,scale={width}:{height}:force_original_aspect_ratio=decrease",
                           "-frames:v", 1, "-f", "image2pipe", "-vcodec", "png", "pipe:1")
            x, y = (i % cols)*width, (i // cols)*(height+22)
            with Image.open(io.BytesIO(data)) as frame:
                canvas.paste(frame, (x+(width-frame.width)//2, y))
            minutes, millis = divmod(round(point*1000), 60000)
            stamp = f"{minutes//60:02}:{minutes%60:02}:{millis//1000:02}.{millis%1000:03}"
            draw.text((x+8, y+height+1), stamp, font=font, fill="#FFFFFF")
        buffer = io.BytesIO()
        canvas.save(buffer, "JPEG", quality=87)
        data = buffer.getvalue()
    if not data or len(data) > 4*1024**2:
        raise ValueError("未生成有效预览，请缩小时间或取样范围。")
    with target.open("xb") as out:
        try:
            out.write(data)
            out.flush()
        except BaseException:
            out.close()
            target.unlink(missing_ok=True)
            raise
    return dict(file=target.name, bytes=len(data), window=[start, end])


def seconds(value):
    if type(value) not in (int, float) or not math.isfinite(value):
        raise ValueError("时间应为原始视频中的秒数。")
    return round(value, 3)


def plan_clips(source, info, plan):
    if not isinstance(plan, dict) or set(plan) != {"sourceSha256", "clips"}:
        raise ValueError("剪辑计划需要 sourceSha256 和 clips。")
    if plan["sourceSha256"] != sha256(source):
        raise ValueError("原片与剪辑计划不一致，请重新检查。")
    if not isinstance(plan["clips"], list) or not 1 <= len(plan["clips"]) <= 500:
        raise ValueError("每批请指定 1 至 500 道题。")
    prefix = re.sub(r"[\s+＋_-]*T\d+\s*[-–—－]\s*T\d+\s*$", "", source.stem, flags=re.I) or source.stem
    seen, clips, last = set(), [], 0
    for item in plan["clips"]:
        if not isinstance(item, dict) or set(item) - {"label", "group", "ranges", "freezeAt"}:
            raise ValueError("剪辑项只支持 label、group、ranges、freezeAt。")
        match = re.fullmatch(r"(例|T)?([1-9][0-9]{0,4})", str(item.get("label")))
        if not match:
            raise ValueError("例题使用「例1」，练习使用「T1」或「1」。")
        label = (match[1] or "T") + match[2]
        group = item.get("group", 1)
        if type(group) is not int or not 1 <= group <= 500:
            raise ValueError("分组必须是 1 到 500 的整数。")
        if (group, label) in seen:
            raise ValueError("同一份计划中题号重复，分段讲解请合并到一个 ranges。")
        seen.add((group, label))
        ranges = item.get("ranges")
        if not isinstance(ranges, list) or not 1 <= len(ranges) <= 16:
            raise ValueError("每题需要 1 至 16 段保留区间。")
        spans = []
        for span in ranges:
            if not isinstance(span, list) or len(span) != 2:
                raise ValueError("保留区间格式为 [开始秒数, 结束秒数]。")
            begin, end = map(seconds, span)
            if begin < last or end-begin < max(0.1, 1/info["fps"]) or end > info["duration"] + 0.001:
                raise ValueError(f"{label} 的区间过短、重叠、逆序或超出原片范围。")
            spans.append((begin, end))
            last = end
        freeze = seconds(item["freezeAt"]) if "freezeAt" in item else None
        if freeze is not None and not begin + 1/info["fps"] <= freeze < end:
            raise ValueError(f"{label} 的定格时间须在最后一个区间内。")
        grouped = f"第{group}组-{label}" if "group" in item else label
        name = f"{prefix}-{grouped}.mp4"
        key = json.dumps([1, plan["sourceSha256"], grouped, spans, freeze], ensure_ascii=True)
        clips.append(dict(label=label, file=name, ranges=spans, freezeAt=freeze,
                          duration=round(sum(b-a for a, b in spans), 3),
                          planHash=hashlib.sha256(key.encode()).hexdigest()))
    return clips


def encode(source, stage, info, clip):
    # Each input seeks to one retained span. Keep video frames and audio samples
    # on separate timelines so rounding a frame never pads the teacher's voice.
    fps = info["fps"]
    inputs, filters, video, audio = [], [], [], []
    elapsed = frames = 0
    for i, (start, stop) in enumerate(clip["ranges"]):
        length = stop-start
        lead = min(start, 0.25)
        inputs.extend(["-threads", "1", "-ss", start-lead, "-t", length+lead, "-i", source])
        elapsed += length
        count = round(round(elapsed, 3)*fps) - frames
        frames += count
        frozen = i == len(clip["ranges"])-1 and clip["freezeAt"] is not None
        active = clip["freezeAt"]-start if frozen else length
        hold = length-active + 1
        filters.append(
            f"[{i}:V:0]setpts=PTS-{lead}/TB,trim=end={active:.6f},"
            f"tpad=stop_mode=clone:stop_duration={hold:.6f},"
            f"fps={fps}:start_time=0:round=up,trim=end_frame={count},"
            f"pad=ceil(iw/2)*2:ceil(ih/2)*2,format=yuv420p[v{i}]")
        video.append(f"[v{i}]")
        samples = round(length*48000)
        filters.append(
            f"[{i}:{info['audio']}]aresample=48000:async=1:first_pts=0,"
            f"atrim=start_sample={round(lead*48000)},apad=whole_len={samples},"
            f"atrim=end_sample={samples},asetpts=N/SR/TB[a{i}]")
        audio.append(f"[a{i}]")
    filters.append("".join(video) + f"concat=n={len(video)}:v=1:a=0,setpts=N/{fps}/TB[video]")
    filters.append("".join(audio) + f"concat=n={len(audio)}:v=0:a=1,asetpts=N/SR/TB[audio]")

    def monitor(line):
        if line.startswith("frame="):
            check_space(stage.parent)

    stream(["-v", "error", "-progress", "pipe:1", *inputs,
            "-filter_complex_threads", "2", "-filter_complex", ";".join(filters),
            "-map", "[video]", "-map", "[audio]", "-map_metadata", "-1", "-map_chapters", "-1",
            "-c:v", "libx264", "-crf", "18", "-preset", "veryfast", "-pix_fmt", "yuv420p",
            "-r", str(fps), "-fps_mode", "cfr", "-c:a", "aac", "-b:a", "128k",
            "-movflags", "+faststart", "-n", stage], monitor)


def verify(stage, clip, fps):
    summary = probe(stage)
    if abs(summary["duration"]-clip["duration"]) > max(0.06, 1/fps):
        raise ValueError(f"{clip['label']} 成片时长与计划不符。")
    # -xerror makes even a recovered decoding error fatal.
    status = capture("-progress", "pipe:1", "-i", stage, "-map", "0:V:0", "-map",
                     "0:a:0", "-f", "null", "-")
    counts = re.findall(rb"frame=\s*(\d+)", status)
    if not counts or int(counts[-1]) != round(clip["duration"]*fps):
        raise ValueError(f"{clip['label']} 解码帧数与计划不符。")
    return sha256(stage)


@contextmanager
def writer_lock(directory, magic):
    # Reuse one staging slot. Its owner lock is released by the OS even on crashes.
    directory.mkdir(exist_ok=True)
    if directory.resolve() != directory:
        raise ValueError("临时目录不能是链接。")
    marker = directory / "writer.lock"
    if not marker.exists():
        if any(directory.iterdir()):
            raise ValueError("无法确认临时目录归属。")
        with marker.open("xb") as out:
            out.write(magic)
    if marker.is_symlink() or marker.stat().st_size != len(magic):
        raise ValueError("无法确认临时目录归属。")
    with marker.open("r+b") as lock:
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            raise ValueError("此目录已有剪辑任务在运行。") from exc
        lock.seek(0)
        if lock.read() != magic:
            raise ValueError("无法确认临时目录归属。")
        yield


@contextmanager
def workspace(parent):
    directory = parent / ".gewu-video"
    with writer_lock(directory, b"gewu-study-video-v1"):
        stage = directory / "encoding.mp4"
        note = directory / "receipt.tmp"

        def clean():
            for path in (stage, note):
                if path.is_symlink():
                    raise ValueError("临时文件不能是链接。")
                path.unlink(missing_ok=True)
        clean()
        try:
            yield stage, note
        finally:
            clean()


def receipt(target):
    key = hashlib.sha256(target.name.encode("utf-8")).hexdigest()
    return target.parent / ".gewu-video" / (key + ".json")


def reused(target, clip):
    if not os.path.lexists(target):
        return False
    proof = receipt(target)
    if (target.is_file() and not target.is_symlink() and proof.is_file()
            and proof.resolve() == proof and proof.stat().st_size < 1024):
        saved = json.loads(proof.read_text(encoding="utf-8"))
        if (isinstance(saved, dict) and saved.get("planHash") == clip["planHash"]
                and saved.get("sha256") == sha256(target)):
            clip.update(status="reused", sha256=saved["sha256"])
            return True
    raise ValueError(f"目标已存在且来源、剪辑计划或内容校验不符，保留原文件 {target.name}。")


def split(source, info, plan, parent, apply=False):
    stat = identity(source)
    clips = plan_clips(source, info, plan)
    parent = parent.resolve()
    for clip in clips:
        clip["status"] = "planned"
        reused(parent / clip["file"], clip)
    if apply:
        parent.mkdir(parents=True, exist_ok=True)
        with workspace(parent) as (stage, note):
            for clip in clips:
                target = parent / clip["file"]
                if identity(source) != stat:
                    raise ValueError("处理期间原片发生变化，已暂停。")
                if reused(target, clip):
                    continue
                check_space(parent, max(8*1024**2, int(stat[1]*clip["duration"]/info["duration"])))
                encode(source, stage, info, clip)
                digest = verify(stage, clip, info["fps"])
                if identity(source) != stat:
                    raise ValueError("处理期间原片发生变化，未发布当前成片。")
                # Write the receipt first. A crash can leave an unused receipt,
                # but never a partial MP4 visible to the folder importer.
                proof = dict(planHash=clip["planHash"], sha256=digest)
                with note.open("x", encoding="utf-8") as out:
                    json.dump(proof, out)
                os.replace(note, receipt(target))
                if os.name == "nt":
                    os.rename(stage, target)  # Windows refuses an existing destination.
                else:
                    os.link(stage, target)
                    stage.unlink()
                clip.update(status="created", sha256=digest)
    return dict(sourceSha256=plan["sourceSha256"], applied=apply, clips=clips)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    actions = parser.add_subparsers(dest="action", required=True)
    for action in ("inspect", "sheet", "listen", "split"):
        command = actions.add_parser(action)
        command.add_argument("source", type=Path)
        if action == "split":
            command.add_argument("plan", type=Path)
            command.add_argument("--out", type=Path, required=True)
            command.add_argument("--apply", action="store_true")
        else:
            command.add_argument("--start", type=float, default=0)
            command.add_argument("--end", type=float)
            if action in ("sheet", "listen"):
                command.add_argument("target", type=Path)
            if action == "sheet":
                selection = command.add_mutually_exclusive_group()
                selection.add_argument("--count", type=int, default=12)
                selection.add_argument("--times", type=float, nargs="+")
    args = parser.parse_args(argv)
    source = args.source.resolve()
    info = probe(source)
    if args.action == "inspect":
        return inspect(source, info, args.start, args.end)
    if args.action == "split":
        if args.plan.stat().st_size > 1024**2:
            raise ValueError("剪辑计划过大。")
        plan = json.loads(args.plan.read_text(encoding="utf-8-sig"))
        return split(source, info, plan, args.out, args.apply)
    return preview(source, info, args)


if __name__ == "__main__":
    try:
        print(json.dumps(main(), ensure_ascii=False))
    except (ValueError, OSError, ImportError, OverflowError) as error:
        print(json.dumps({"error": str(error)}, ensure_ascii=False), file=sys.stderr)
        sys.exit(1)
