#!/bin/sh
# quadfile-watcher: internet only (no home LAN, tailnet, link-local, multicast,
# or host-local services on lo). Only systemd-resolved stub DNS (127.0.0.53:53)
# is allowed on loopback.
U=$(id -u quadfile-watcher) || exit 0
for T in iptables ip6tables; do
  $T -N QFW_GUARD 2>/dev/null || $T -F QFW_GUARD
  $T -C OUTPUT -m owner --uid-owner "$U" -j QFW_GUARD 2>/dev/null || $T -I OUTPUT 1 -m owner --uid-owner "$U" -j QFW_GUARD
done
iptables -A QFW_GUARD -o lo -d 127.0.0.53 -p udp --dport 53 -j RETURN
iptables -A QFW_GUARD -o lo -d 127.0.0.53 -p tcp --dport 53 -j RETURN
for n in 127.0.0.0/8 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 169.254.0.0/16 100.64.0.0/10 224.0.0.0/4; do
  iptables -A QFW_GUARD -d $n -j REJECT
done
for n in ::1/128 fc00::/7 fe80::/10 ff00::/8 fd7a:115c:a1e0::/48; do
  ip6tables -A QFW_GUARD -d $n -j REJECT
done
