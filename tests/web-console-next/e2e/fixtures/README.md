# Test clips

Two seconds of ffmpeg's test pattern, 160 x 120, ten frames a second, no
sound: the smallest real videos the browsers will play.

    ffmpeg -f lavfi -i "testsrc=size=160x120:rate=10" -t 2 -c:v libvpx -b:v 40k -an clip.webm
    ffmpeg -f lavfi -i "testsrc=size=160x120:rate=10" -t 2 -c:v libx264 -pix_fmt yuv420p -profile:v baseline -movflags +faststart -b:v 40k -an clip.mp4

The browsers Playwright ships differ in what they decode (its Chromium has
no H.264; its WebKit depends on the platform), so `media-video.spec.ts`
picks the clip the engine says it can play.
