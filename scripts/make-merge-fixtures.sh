#!/usr/bin/env bash
# Synthetic "phone" clips for the merge tests: each one carries a big number, spoken sentences with
# pauses, and one of the defects that ZacZac has to handle. Needs ffmpeg and espeak-ng.
set -euo pipefail
cd "$(dirname "$0")/.."
out=tests/media/merge
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$out"
ff() { ffmpeg -hide_banner -loglevel error -y -threads 2 "$@"; }
x264=(-c:v libx264 -preset veryfast -crf 24 -pix_fmt yuv420p -g 30 -c:a aac -b:a 128k)

# A detailed still picture to pan across: scene <name> <mandelbrot options> <hue>
scene() { ff -f lavfi -i "mandelbrot=s=2400x1600:$2" -frames:v 1 -vf "hue=h=$3:s=1.3,eq=brightness=0.08" "$tmp/$1.png"; }
scene s1 "start_scale=0.02:start_x=-0.7436:start_y=0.1318" 0
scene s2 "start_scale=0.3:start_x=-1.25:start_y=0.02" 120
scene s3 "start_scale=0.05:start_x=-0.16:start_y=1.04" 200
scene s4 "start_scale=0.01:start_x=-1.768:start_y=0.002" 60
scene s5 "start_scale=0.09:start_x=0.28:start_y=0.53" 280
scene s6 "start_scale=0.006:start_x=-0.1011:start_y=0.9563" 160

# Speech track: say <name> <volume> <item>...   a number is a silence in seconds, the rest is spoken
say() {
  local name=$1 vol=$2 k=0 list="" ; shift 2
  for x in "$@"; do
    if [[ $x =~ ^[0-9.]+$ ]]; then ff -f lavfi -i "anullsrc=r=48000:cl=mono:d=$x" "$tmp/$name-$k.wav"
    else espeak-ng -v it -s 150 -w "$tmp/raw.wav" "$x"; ff -i "$tmp/raw.wav" -ar 48000 -ac 1 "$tmp/$name-$k.wav"; fi
    list+="file '$name-$k.wav'"$'\n'; k=$((k + 1))
  done
  printf %s "$list" > "$tmp/$name.txt"
  # A little room noise, as in any real recording.
  ff -f concat -i "$tmp/$name.txt" -f lavfi -i "anoisesrc=c=pink:a=0.004:r=48000:seed=5" -filter_complex "[0][1]amix=duration=first:normalize=0,volume=$vol" "$tmp/$name.wav"
}
# pan <still> <w> <h> <fps> <number>: the filter that films it by hand
pan() { echo "fps=$3,crop=$1:$2:x='(iw-ow)/2+120*sin(t*0.5)':y='(ih-oh)/2+60*sin(t*0.37)',drawtext=text='$4':fontsize=h/3:fontcolor=white:borderw=12:x=(w-tw)/2:y=(h-th)/2"; }

say v1 0.25 2.6 "Buongiorno a tutti, siamo arrivati al lago." 0.9 "Oggi il tempo è bellissimo e l'acqua è calma." 0.8 "Adesso andiamo a fare una passeggiata." 1.2
say v2 1.6 0.7 "Eccoci sul sentiero, guardate che panorama." 0.8 "Laggiù si vede il paese con il campanile." 3.2
say v4 0.8 0.5 "Aspettiamo che arrivi il treno." 11 "Eccolo finalmente, saliamo tutti." 0.8
# 1. landscape 1080p, 30 fps, quiet voice, lens covered (black) for the first 2 s
D=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$tmp/v1.wav")
ff -loop 1 -framerate 30 -i "$tmp/s1.png" -i "$tmp/v1.wav" -t "$D" -vf "$(pan 1920 1080 30 1),drawbox=t=fill:color=black:enable='lt(t,2)'" "${x264[@]}" -metadata creation_time=2026-08-01T10:00:00Z "$out/IMG_0107.mp4"
# 1b. the same take sent through a chat: smaller, softer, shorter by half a second
ff -ss 0.5 -i "$out/IMG_0107.mp4" -vf "scale=960:-2,gblur=1.1" "${x264[@]}" -crf 34 -metadata creation_time=2026-08-01T10:01:00Z "$out/copy-of-107.mp4"
# 2. portrait by rotation metadata, 25 fps, loud voice, phone put away shaking in the last 2 s
D=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$tmp/v2.wav")
E=$(awk "BEGIN{print $D-2}")
ff -loop 1 -framerate 25 -i "$tmp/s2.png" -i "$tmp/v2.wav" -t "$D" -vf "fps=25,crop=720:1280:x='(iw-ow)/2+80*sin(t*0.5)+gt(t,$E)*700*sin(t*23)':y='(ih-oh)/2+40*sin(t*0.4)+gt(t,$E)*150*sin(t*31)',gblur=sigma=14:enable='gt(t,$E)',drawtext=text=2:fontsize=h/4:fontcolor=white:borderw=12:x=(w-tw)/2:y=(h-th)/2:enable='lt(t,$E)',transpose=2" "${x264[@]}" "$tmp/rot.mp4"
ff -display_rotation 270 -i "$tmp/rot.mp4" -c copy -metadata creation_time=2026-08-01T10:05:00Z "$out/IMG_0021.mov"
# 3. 60 fps, square, no sound
ff -loop 1 -framerate 60 -i "$tmp/s3.png" -t 7 -vf "$(pan 1080 1080 60 3)" "${x264[@]}" -an -metadata creation_time=2026-08-01T10:09:00Z "$out/IMG_0044.mp4"
# 4. 4:3 on a tripod: a sentence, eleven seconds of nothing, a sentence
D=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$tmp/v4.wav")
ff -loop 1 -framerate 30 -i "$tmp/s4.png" -i "$tmp/v4.wav" -t "$D" -vf "crop=1440:1080,scale=960:720,drawtext=text=4:fontsize=h/3:fontcolor=white:borderw=12:x=(w-tw)/2:y=(h-th)/2" "${x264[@]}" -metadata creation_time=2026-08-01T12:00:00Z "$out/IMG_0002.mp4"
# 5. the next day, more than four minutes: speech all along, twenty seconds in a pocket, 24 fps, and
# every ten seconds a white flash together with a beep, to check that sound and picture stay together
lines=("Questa è la seconda giornata del nostro viaggio." "Ieri abbiamo camminato per quasi dieci chilometri." "Stamattina siamo partiti presto con il pullman." "La guida ci racconta la storia del castello." "Fu costruito nel dodicesimo secolo da una famiglia nobile." "Poi venne distrutto e ricostruito due volte." "Dalle finestre si vede tutta la valle." "Nel cortile c'è un pozzo molto profondo.")
parts=(0.6)
for i in $(seq 0 60); do parts+=("${lines[$((i % 8))]}" "$(awk "BEGIN{print 0.6+($i%4)*0.25}")"); done
say v5 0.6 "${parts[@]}"
ff -loop 1 -framerate 24 -i "$tmp/s5.png" -i "$tmp/v5.wav" -f lavfi -i "sine=f=2500:r=48000" -t 260 \
  -filter_complex "[0:v]$(pan 1280 720 24 5),drawbox=x=0:y=0:w=160:h=160:t=fill:color=white:enable='lt(mod(t,10),0.125)',drawbox=t=fill:color=0x050505:enable='between(t,120,140)'[v];[1:a]volume=0.05:enable='between(t,120,140)'[s];[2:a]volume='if(lt(mod(t,10),0.125),4,0)':eval=frame[b];[s][b]amix=2:duration=first:normalize=0[a]" \
  -map "[v]" -map "[a]" "${x264[@]}" -metadata creation_time=2026-08-02T09:00:00Z "$out/IMG_0003.mp4"
# 6. a shot by mistake, all dark; and a photo taken between 2 and 3
ff -loop 1 -framerate 30 -i "$tmp/s6.png" -t 5 -vf "crop=1280:720,eq=brightness=-0.62:contrast=0.3" "${x264[@]}" -an -metadata creation_time=2026-08-01T10:30:00Z "$out/IMG_0090.mp4"
ff -i "$tmp/s6.png" -vf "scale=1600:1066,drawtext=text=P:fontsize=h/3:fontcolor=white:borderw=12:x=(w-tw)/2:y=(h-th)/2" "$out/IMG_$(date -d 2026-08-01T10:07:00Z +%Y%m%d_%H%M%S).jpg"
# Two pieces from the same camera, ready to be joined without encoding again.
for n in 7 8; do
  ff -loop 1 -framerate 30 -i "$tmp/s$((n - 3)).png" -i "$tmp/v$([ $n = 7 ] && echo 1 || echo 2).wav" -t 6 -vf "$(pan 1280 720 30 $n)" "${x264[@]}" -metadata creation_time=2026-08-03T0$n:00:00Z "$out/same-camera-$n.mp4"
done
ls -la "$out"
