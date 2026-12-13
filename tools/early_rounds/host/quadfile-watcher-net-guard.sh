#!/bin/sh
# quadfile-watcher: internet only. Mirrors /usr/local/sbin/gha-runner-net-guard.sh:
# no home LAN, no tailnet, no link-local or multicast; loopback DNS allowed.
U=$(id -u quadfile-watcher) || exit 0
for T in iptables ip6tables; do
  $T -N QFW_GUARD 2>/dev/null || $T -F QFW_GUARD
  $T -C OUTPUT -m owner --uid-owner "$U" -j QFW_GUARD 2>/dev/null || $T -I OUTPUT 1 -m owner --uid-owner "$U" -j QFW_GUARD
  $T -A QFW_GUARD -o lo -j RETURN
done
for n in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 169.254.0.0/16 100.64.0.0/10 224.0.0.0/4; do iptables -A QFW_GUARD -d $n -j REJECT; done
for n in fc00::/7 fe80::/10 ff00::/8 fd7a:115c:a1e0::/48; do ip6tables -A QFW_GUARD -d $n -j REJECT; done
