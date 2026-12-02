#!/bin/sh
# One-time setup on Debian/Ubuntu x86_64 for rendering the demo video.
#
# fframes links a prebuilt FFmpeg that was built against x264 ABI 163, while current Debian ships
# libx264-164. This installs Debian's libx264-163 next to it (they coexist) and points the linker
# at it through /usr/local/lib/x264-163, which .cargo/config.toml adds to the search path.
set -eu
sudo apt-get install -y build-essential pkg-config clang nasm libx264-dev
if [ ! -e /usr/lib/x86_64-linux-gnu/libx264.so.163 ]; then
  deb=$(mktemp -d)/libx264-163.deb
  curl -fsSL -o "$deb" \
    "https://snapshot.debian.org/file/f647cd460e1ba1b82931cd934a41962772b73f9a"
  echo "f647cd460e1ba1b82931cd934a41962772b73f9a  $deb" | sha1sum -c -
  sudo dpkg -i "$deb"
fi
sudo mkdir -p /usr/local/lib/x264-163
sudo ln -sf /usr/lib/x86_64-linux-gnu/libx264.so.163 /usr/local/lib/x264-163/libx264.so
command -v cargo >/dev/null || curl -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal
