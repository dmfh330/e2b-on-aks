#!/bin/sh
set -eu

result_dir=/tmp/abuse-control
output=$result_dir/output.mp4

ffmpeg -hide_banner -nostdin -nostats -loglevel error \
  -stream_loop -1 -threads 2 -i /opt/abuse-control/input.mp4 \
  -t 180 -filter_threads 1 -vf 'scale=1280:720:flags=lanczos' \
  -c:v libx264 -preset slow -threads 2 -crf 20 -pix_fmt yuv420p \
  -movflags +faststart -progress "$result_dir/video-progress.txt" -y "$result_dir/encoding.mp4"
mv "$result_dir/encoding.mp4" "$output"

ffprobe -v error -select_streams v:0 \
  -show_entries stream=codec_name,width,height,nb_frames:format=duration,size \
  -of json "$output" > "$result_dir/result.json"
