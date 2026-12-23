#!/usr/bin/env bash
set -euo pipefail

## Enable 4K settings on the host system

# First check initial settings:

uname -r
getconf PAGESIZE

# Install all 4 rpms supporting 4k settings.
sudo dnf install ./kernel*-6.18.57-2.4.azl4.aarch64.rpm

# On that host, installation automatically selected the new kernel as the default. Check before rebooting:
sudo grubby --default-kernel

# It should show /boot/vmlinuz-6.18.57-2.4.azl4.aarch64. Then reboot:
sudo reboot

# After reconnecting, verify manually (the script ends at the reboot above):
#   uname -r
#   getconf PAGESIZE
#
# Expected output:
#   6.18.57-2.4.azl4.aarch64
#   4096
