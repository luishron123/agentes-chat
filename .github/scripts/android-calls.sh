#!/usr/bin/env bash
# A call that goes on away from the app, walked on the emulator from android-screens.sh with the made-up workspace
# (apps/mobile/pictures/calls.ts: a call's id is its script). Each row says what it saw and what must be true in
# calls.txt, one that isn't fails the walk, and a picture is taken where there is something to look at. "Beats" are the
# call's heartbeats, one every 10 s: the voice service lets go of a phone it doesn't hear for 30.
set -uo pipefail
out="$1"
pkg="$2"
said="$out/calls.txt"
north=00000000-0000-4000-8000-000000000002
acme=00000000-0000-4000-8000-000000000001
launch=00000000-0000-4000-8000-0000000000c9
failures=0

open() { adb shell "am start -W -a android.intent.action.VIEW -d 'agenteschat://$1' $pkg" > /dev/null; }
key() { adb shell input keyevent "$1"; }
shot() { adb exec-out screencap -p > "$out/calls-$1.png"; }
lines() { adb logcat -d -s ReactNativeJS:V 2> /dev/null | grep "\[call\] $1 " || true; }
beats() { lines state | wc -l | tr -d ' '; }
service() { adb shell dumpsys activity services "$pkg" | grep -c 'ServiceRecord.*CallService' || true; }
recording() { adb shell dumpsys audio | sed -n '/RecordActivityMonitor/,/^$/p' | grep -c "pack:$pkg" || true; }
awake() { adb shell dumpsys power | grep -c "PARTIAL_WAKE_LOCK.*$pkg:call" || true; }
# row <what it is> <what was seen> <test's operator> <what must be>
row() {
  verdict=ok
  test "$2" "$3" "$4" || { verdict=FAILED; failures=$((failures + 1)); }
  echo "$verdict  $1: $2 (must be $3 $4)" | tee -a "$said"
}
# A press on the call's notification, in the open shade or on the locked phone: `hangup`, `mute`, its `body`, or the
# notification `under` it. Its clock ticks every second and uiautomator reads only a screen that holds still, so
# Android's own red button is found in the picture, the others from there. Before Android 12, whose notification has no
# such button, what each press sends is sent.
red() {
  adb exec-out screencap | python3 -c '
import struct, sys
d = sys.stdin.buffer.read()
w, h = struct.unpack("<II", d[:8])
start = len(d) - w * h * 4
red = []
for y in range(0, h, 6):
    for x in range(0, w, 6):
        at = start + (y * w + x) * 4
        if d[at] > 180 and d[at + 1] < 70 and d[at + 2] < 70:
            red.append((x, y))
if len(red) > 100:
    print(sum(x for x, _ in red) // len(red), sum(y for _, y in red) // len(red), w)
'
}
press() {
  at=$(red)
  # Folded on the locked phone: its arrow opens it there, or the shade.
  [ -n "$at" ] || { adb shell input tap 964 710; sleep 2; at=$(red); }
  [ -n "$at" ] || { shade; at=$(red); }
  if [ -z "$at" ]; then
    echo "no red button on screen for \"$1\"" >> "$said"
    case "$1" in
      hangup) adb shell am start-service -n "$pkg/chat.agentes.callservice.CallService" -a onHangUp -d "agenteschat://call/$call" ;;
      mute) adb shell am start-service -n "$pkg/chat.agentes.callservice.CallService" -a onMute -d "agenteschat://call/$call" ;;
      body) open "call/$call" ;;
    esac > /dev/null 2>&1
    adb shell cmd statusbar collapse
    return
  fi
  # shellcheck disable=SC2086
  set -- "$1" $at
  case "$1" in
    hangup) adb shell input tap "$2" "$3" ;;
    mute) adb shell input tap $(($4 - $2)) "$3" ;;
    body) adb shell input tap "$2" $(($3 - $4 / 7)) ;;
    under) adb shell input tap $(($4 / 2)) $(($3 + $4 * 3 / 10)) ;;
  esac
}
# The app from nothing, in Northwind, joining the call by its link.
join() {
  adb logcat -d -v time '*:W' ReactNativeJS:V >> "$out/calls-log.txt" 2>&1 || true
  call="north_${launch}_$1"
  adb shell am force-stop "$pkg"
  key 224
  adb shell wm dismiss-keyguard
  adb logcat -c
  open "link?org=$north&to=/"
  sleep 15
  open "call/$call?answer=1"
  for _ in $(seq 40); do
    [ "$(beats)" = 0 ] || break
    sleep 1
  done
  sleep 8
  if [ "$(beats)" = 0 ]; then
    echo "not in the call $1" >> "$said"
    shot "not-in-$1"
  fi
}
# The beats of so many seconds from now.
beats_in() {
  was=$(beats)
  sleep "$1"
  echo $(($(beats) - was))
}

shade() {
  adb shell cmd statusbar expand-notifications
  sleep 2
}
# The page of the call, opened in the call's own workspace, reads the call there.
reads() { lines get | wc -l | tr -d ' '; }
noticed() { adb shell dumpsys notification --noredact | grep -cE "String \\($1\\)|\"$1\" ->" || true; }

adb root > /dev/null 2>&1
adb wait-for-device

# It goes on away from the app, with nobody touching the phone, until it asks whether they are still there.
join ada_rings
shot joined
row 'joined: the ongoing notification' "$(service)" -ge 1
row 'joined: the microphone open' "$(recording)" -ge 1
row 'joined: the processor kept awake' "$(awake)" -ge 1
key 3
row 'the home screen, 60 s: beats' "$(beats_in 60)" -ge 5
shade
shot away
press mute
sleep 3
shot away-muted
row 'muted on its notification: it says Unmute' "$(noticed Unmute)" -ge 1
shade
press mute
sleep 3
row 'and unmuted there: the microphone open again' "$(recording)" -ge 1
adb shell cmd statusbar collapse
key 223
row 'the screen off, 180 s: beats' "$(beats_in 180)" -ge 17
sleep 65
row 'alone and quiet: Still here? asked' "$(noticed 'Still here\?')" -ge 1
key 224
adb shell wm dismiss-keyguard
sleep 1
shade
shot still-here
was=$(lines activity | wc -l)
press under
sleep 5
shot still-here-tapped
row 'Still here? pressed: the server told' "$(lines activity | wc -l | tr -d ' ')" -gt "$was"
row 'and still in the call 70 s later: beats' "$(beats_in 70)" -ge 5

# The app swiped away.
join ada_rings
pid=$(adb shell pidof "$pkg")
task() { adb shell dumpsys activity activities | grep -E "Task(Record)?\{.*A=.*:$pkg" | grep -oE '#[0-9]+ ' | tr -d '# ' | grep -v '^0$' | sort -u | head -1; }
key 187
# The first touch may only put a tip of the system's away.
for _ in 1 2 3; do
  sleep 2
  adb shell input swipe 540 1300 540 100 200
  sleep 2
  [ -z "$(task)" ] && break
done
if [ -n "$(task)" ]; then
  echo "the swipe didn't take: Clear all, past the last app, does the same" >> "$said"
  key 3
  sleep 1
  key 187
  sleep 2
  for _ in 1 2 3; do adb shell input swipe 200 1200 900 1200 200; sleep 1; done
  shot swiped-all
  adb shell input tap 213 1193
  sleep 2
  [ -z "$(task)" ] || adb shell am stack remove "$(task)" > /dev/null 2>&1
  sleep 2
fi
shot swiped
key 3
row 'swiped away: its task gone' "$(task | wc -l | tr -d ' ')" -eq 0
[ -z "$(task)" ] || adb shell dumpsys activity activities | grep "A=.*:$pkg" >> "$said"
row 'swiped away, 60 s: beats' "$(beats_in 60)" -ge 5
row 'swiped away: the same process' "$(adb shell pidof "$pkg")" = "$pid"
shade
was=$(reads)
press body
sleep 10
shot swiped-back
row 'its notification pressed: the call on screen' "$(reads)" -gt "$was"

# The other side ends it while the app is away.
join ada_rings_ends30
key 3
sleep 30
row 'ended by the other side, away: no notification' "$(service)" -eq 0
row 'ended by the other side, away: the microphone closed' "$(recording)" -eq 0
row 'ended by the other side, away: the phone may sleep' "$(awake)" -eq 0

# Adding an account: nobody is signed in on screen, and the call has its line at the foot.
join ada_rings_adds25
sleep 25
shot outside
was=$(reads)
size=$(adb shell wm size | tail -1 | grep -oE '[0-9]+x[0-9]+')
density=$(adb shell wm density | tail -1 | grep -oE '[0-9]+')
# In the line whichever of Android's two navigation bars is under it.
adb shell input tap $((${size%x*} / 4)) $((${size#*x} - 54 * density / 160))
sleep 10
shot outside-back
row 'adding an account, its line pressed: the call in its own' "$(reads)" -gt "$was"
row 'and joined once' "$(lines open | wc -l | tr -d ' ')" -eq 1

# Another workspace on screen.
join ada_rings
open "link?org=$acme&to=/"
sleep 6
shot elsewhere
row 'another workspace on screen: the notification keeps its name' "$(noticed '#launch')" -ge 1
shade
shot elsewhere-shade
was=$(reads)
press body
sleep 6
shot elsewhere-back
row 'its notification pressed there: the call in its own workspace' "$(reads)" -gt "$was"
row 'asked of another workspace' "$(lines astray | wc -l | tr -d ' ')" -eq 0
row 'joined once' "$(lines open | wc -l | tr -d ' ')" -eq 1

# Locked, on a phone that hides what is sensitive there.
adb shell locksettings set-pin 1234 > /dev/null
key 223
sleep 3
key 224
sleep 2
shot locked-open
adb shell settings put secure lock_screen_allow_private_notifications 0
key 223
sleep 3
key 224
sleep 2
shot locked
row 'locked: still in the call' "$(service)" -ge 1
press hangup
sleep 1
shot locked-hung-up
sleep 3
row 'hung up on the locked phone: the server told' "$(lines leave | wc -l | tr -d ' ')" -eq 1
row 'hung up on the locked phone: no notification' "$(service)" -eq 0

# Answered on the locked phone with the app closed, then opened from its notification.
adb shell am force-stop "$pkg"
adb logcat -c
call="north_${launch}_ada_rings"
adb shell "am start -a android.intent.action.VIEW -d 'agentesring://start?after=6&name=Ada&kind=agent&org=$north&call=$call'" > /dev/null
sleep 2
key 223
sleep 9
shot answer
adb shell "rm -f /sdcard/w.xml; uiautomator dump /sdcard/w.xml" > /dev/null 2>&1
at=$(adb exec-out cat /sdcard/w.xml | tr '>' '\n' | grep 'clickable="true"' | grep -E '(text|content-desc)="Answer"' | head -1 |
  sed -E 's/.*bounds="\[([0-9]+),([0-9]+)\]\[([0-9]+),([0-9]+)\]".*/\1 \2 \3 \4/')
# shellcheck disable=SC2086
set -- $at
if [ $# = 4 ]; then adb shell input tap $((($1 + $3) / 2)) $((($2 + $4) / 2)); else echo "no Answer to press" >> "$said"; fi
sleep 20
shot answered
row 'answered on the locked phone, 60 s: beats' "$(beats_in 60)" -ge 5
key 224
adb shell wm dismiss-keyguard
sleep 1
adb shell input text 1234
key 66
sleep 3
shade
was=$(reads)
press body
sleep 8
shot answered-app
row 'unlocked, its notification pressed: the call on screen' "$(reads)" -gt "$was"
row 'answered once' "$(lines open | wc -l | tr -d ' ')" -eq 1
adb shell locksettings clear --old 1234 > /dev/null
adb shell settings put secure lock_screen_allow_private_notifications 1
adb shell wm dismiss-keyguard

# It never comes back: two minutes of trying, one more for the person, then it ends and says so.
join ada_rings_lost20
key 3
sleep 230
row "couldn't reconnect, away: ended" "$(service)" -eq 0
row "couldn't reconnect, away: said" "$(noticed 'Call ended')" -ge 1

adb shell am force-stop "$pkg"
adb logcat -d -v time '*:W' ReactNativeJS:V >> "$out/calls-log.txt" 2>&1 || true
adb logcat -b crash -d > "$out/calls-crash.txt" 2>&1 || true
exit $((failures > 0))
