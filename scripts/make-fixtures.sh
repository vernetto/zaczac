#!/usr/bin/env bash
# Synthetic test media: different sizes, orientations, sharpness, light and sound. Needs ffmpeg.
set -euo pipefail
cd "$(dirname "$0")/.."
out=tests/media
mkdir -p "$out"
ff() { ffmpeg -hide_banner -loglevel error -y "$@"; }
x264=(-c:v libx264 -preset veryfast -pix_fmt yuv420p -g 30)
label() { echo "drawbox=x=0:y=0:w=iw:h=ih/9:color=$1:t=fill,drawbox=x=iw*0.4:y=ih*0.4:w=iw*0.2:h=ih*0.2:color=$2:t=fill"; }

# 1. landscape 1080p, moving, with a tone; middle part in focus only (blurred before 3 s and after 7 s)
ff -f lavfi -i "testsrc2=s=1920x1080:r=30:d=10" -f lavfi -i "sine=f=330:d=10" \
  -vf "gblur=sigma=26:enable='lt(t,3)+gt(t,7)'" "${x264[@]}" -c:a aac -metadata creation_time=2026-08-01T10:00:00Z "$out/a-focus-middle.mp4" &
# 2. portrait by rotation metadata, like a phone (coded 1280x720, shown 720x1280)
ff -f lavfi -i "mandelbrot=s=1280x720:r=30:start_scale=0.6:end_scale=0.05" -f lavfi -i "sine=f=520:d=6" -t 6 \
  -vf "$(label red yellow)" "${x264[@]}" -c:a aac "$out/tmp-rot.mp4" &
# 3. two scenes with a hard cut at 4 s, square, 60 fps, no audio
ff -f lavfi -i "gradients=s=720x720:r=60:d=4:c0=orange:c1=purple:n=2,noise=alls=6:allf=t,$(label blue white)" \
  -f lavfi -i "life=s=360x360:r=60:mold=10:ratio=0.3:death_color=#C83232:life_color=#00ff00,scale=720:720:flags=neighbor,trim=duration=4,setsar=1" \
  -filter_complex "[0:v]setsar=1[a];[a][1:v]concat=n=2:v=1[v]" -map "[v]" "${x264[@]}" -crf 32 -metadata creation_time=2026-08-01T12:00:00Z "$out/c-two-scenes.mp4" &
# 4. night: nearly black
ff -f lavfi -i "testsrc2=s=1280x720:r=30:d=5" -vf "colorlevels=romax=0.1:gomax=0.1:bomax=0.1" "${x264[@]}" -an "$out/d-dark.mp4" &
# 5. WebM (VP8 + Vorbis/Opus), small, 24 fps
ff -f lavfi -i "cellauto=s=80x45:r=24:rule=110,scale=640:360:flags=neighbor,format=yuv420p,hue=h=120*t:s=3" -f lavfi -i "sine=f=220:d=5" -t 5 -c:v libvpx -b:v 1M -c:a libopus "$out/e-small.webm" &
# 6. photos: landscape, portrait, a blurred one, a near duplicate, one with an EXIF orientation
ff -f lavfi -i "testsrc=s=3000x2000:d=1:r=1" -frames:v 1 "$out/p1.jpg" &
ff -f lavfi -i "mandelbrot=s=1500x2000:start_scale=0.02:start_x=-0.7436:start_y=0.1318" -frames:v 1 "$out/p2.jpg" &
ff -f lavfi -i "smptehdbars=s=2400x1600:d=1" -vf "gblur=sigma=70" -frames:v 1 "$out/p3-blurred.jpg" &
ff -f lavfi -i "mandelbrot=s=1500x2000:start_scale=0.0203:start_x=-0.7436:start_y=0.1318" -frames:v 1 -q:v 8 "$out/p4-duplicate.jpg" &
# 7. songs: clicks at 100 bpm
ff -f lavfi -i "aevalsrc='0.8*sin(2*PI*if(lt(mod(t,2.4),0.6),70,700)*t)*exp(-30*mod(t,0.6))+0.05*sin(2*PI*220*t)':d=40:s=44100" -c:a libmp3lame "$out/song-100bpm.mp3" &
wait
ff -display_rotation 90 -i "$out/tmp-rot.mp4" -c copy -metadata creation_time=2026-08-01T11:00:00Z "$out/b-phone-portrait.mov"
rm "$out/tmp-rot.mp4"
# EXIF: orientation 6 (rotate 90 clockwise) and shooting date, written by hand
ff -f lavfi -i "testsrc2=s=1600x1200:d=1:r=1" -vf "$(label red green)" -frames:v 1 "$out/tmp.jpg"
node - "$out" <<'JS'
const fs = require('fs');
const out = process.argv[2];
const jpg = fs.readFileSync(`${out}/tmp.jpg`);
const t = Buffer.alloc(8 + 2 + 24 + 4 + 2 + 12 + 4 + 20);
t.write('MM'); t.writeUInt16BE(42, 2); t.writeUInt32BE(8, 4);
t.writeUInt16BE(2, 8);
t.writeUInt16BE(0x0112, 10); t.writeUInt16BE(3, 12); t.writeUInt32BE(1, 14); t.writeUInt16BE(6, 18);
t.writeUInt16BE(0x8769, 22); t.writeUInt16BE(4, 24); t.writeUInt32BE(1, 26); t.writeUInt32BE(38, 30);
t.writeUInt16BE(1, 38);
t.writeUInt16BE(0x9003, 40); t.writeUInt16BE(2, 42); t.writeUInt32BE(20, 44); t.writeUInt32BE(56, 48);
t.write('2026:08:01 09:00:00\0', 56);
const body = Buffer.concat([Buffer.from('Exif\0\0'), t]);
const head = Buffer.alloc(4); head.writeUInt16BE(0xffe1); head.writeUInt16BE(body.length + 2, 2);
fs.writeFileSync(`${out}/p5-exif-rotated.jpg`, Buffer.concat([jpg.subarray(0, 2), head, body, jpg.subarray(2)]));
fs.unlinkSync(`${out}/tmp.jpg`);
JS
ls -la "$out"
