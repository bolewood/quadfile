#!/bin/bash
set -eu
units="$HOME/.config/systemd/user"
install -Dm600 quadfile-performance@.service "$units/quadfile-performance@.service"
schedule() {
  name=quadfile-performance-$1.timer
  cat > "$units/$name" <<UNIT
[Unit]
Description=Quadfile performance ($1)

[Timer]
OnCalendar=$2
Unit=quadfile-performance@$1.service
AccuracySec=5s
Persistent=true

[Install]
WantedBy=timers.target
UNIT
}
schedule http '*-*-* *:00/5:10'
schedule browser '*-*-* *:02/15:20'
schedule database '*-*-* *:04:10'
schedule gateway '*-*-* *:06:10'
schedule daily '*-*-* 07:10:00'
systemctl --user daemon-reload
systemctl --user enable --now quadfile-performance-{http,browser,database,gateway,daily}.timer
