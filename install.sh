#!/bin/bash
# Vibe Learning：在 Mac 和 Linux 上安装，或者更新到最新。（Windows 用 install.ps1）
#
#   curl -fsSL https://raw.githubusercontent.com/Xingkai98/vibe-learning/main/install.sh | bash
#
# 做的事：
#   1. 确认这台电脑上装了 Claude Code
#   2. 把程序放到 ~/.claude/skills/vibe-learning/（它同时是一个 Claude Code skill，打 /vibe-learning 就能用）
#   3. 找一个 18 版以上的 Node；没有就下载官方的一份，只放在 ~/.vibe-learning/_node/，不动系统
#   4. 运行 setup.mjs：做图标 / 启动入口、桌面放一个快捷方式、打开首页
# 学习记录在 ~/.vibe-learning/，更新时不动。
#
# 测试用的环境变量（平时不用）：VIBE_LEARNING_SOURCE（从本地文件夹装，不下载）、VIBE_LEARNING_DIR（装到哪）、
# VIBE_LEARNING_HOME（数据目录）、VIBE_LEARNING_APP_DIR、VIBE_LEARNING_DESKTOP、VIBE_LEARNING_NO_OPEN、
# VIBE_LEARNING_NODE_DOWNLOAD、VIBE_LEARNING_REPO
set -euo pipefail

# 整个脚本包在 main 里：用 curl … | bash 运行时，bash 先读完整个脚本再执行
main() {

  REPO="${VIBE_LEARNING_REPO:-Xingkai98/vibe-learning}"
  BRANCH="${VIBE_LEARNING_BRANCH:-main}"
  DIR="${VIBE_LEARNING_DIR:-$HOME/.claude/skills/vibe-learning}"
  DATA="${VIBE_LEARNING_HOME:-$HOME/.vibe-learning}"
  NODE_MAJOR=22

  step() { printf '\n▶ %s\n' "$*"; }
  fail() { printf '\n✗ 没装好：%s\n' "$*" >&2; exit 1; }

  case "$(uname -s)" in
    Darwin) OS=darwin ;;
    Linux) OS=linux ;;
    MINGW*|MSYS*|CYGWIN*) fail "Windows 上请用 PowerShell 运行 install.ps1，不要用 install.sh。" ;;
    *) fail "Vibe Learning 目前支持 Mac、Linux 和 Windows。这台电脑是 $(uname -s)。" ;;
  esac
  case "$(uname -m)" in
    arm64|aarch64) ARCH=arm64 ;;
    x86_64|amd64) ARCH=x64 ;;
    armv7l) ARCH=armv7l ;;
    *) fail "不认识这台电脑的芯片：$(uname -m)" ;;
  esac

  # ---------- 1. Claude Code ----------
  step "检查 Claude Code"
  CLAUDE="$(command -v claude 2>/dev/null || true)"
  for c in "$HOME/.local/bin/claude" "$HOME/.claude/local/claude" "$HOME/.npm-global/bin/claude" /opt/homebrew/bin/claude /usr/local/bin/claude /usr/bin/claude; do
    if [ -z "$CLAUDE" ] && [ -x "$c" ]; then CLAUDE="$c"; fi
  done
  [ -n "$CLAUDE" ] || fail "这台电脑上找不到 Claude Code。先装好它并登录（https://claude.com/claude-code），再运行一次。"
  # 启动入口会记下现在的 PATH，确保里面有 claude
  export PATH="$(dirname "$CLAUDE"):$PATH"
  echo "  找到了：$CLAUDE"

  # ---------- 2. 程序 ----------
  step "下载 Vibe Learning"
  mkdir -p "$(dirname "$DIR")"
  if [ -e "$DIR" ] && [ ! -f "$DIR/serve.mjs" ]; then
    fail "$DIR 已经有别的东西了（不是 Vibe Learning）。挪走它再运行一次。"
  fi
  copy_tree() {
    [ "$(cd "$1" && pwd)" = "$(cd "$2" 2>/dev/null && pwd)" ] && return 0
    # 优先用 rsync（能顺手删掉源里已经没有的文件）；没有 rsync 就用 tar，Linux 上常见
    if command -v rsync >/dev/null 2>&1; then
      rsync -a --delete --exclude .git --exclude local "$1/" "$2/"
    else
      mkdir -p "$2"
      (cd "$1" && tar -cf - --exclude=.git --exclude=local .) | tar -xf - -C "$2"
    fi
  }
  # Mac 上 /usr/bin/git 是 Xcode 的壳：没装命令行工具时它会弹窗，不能用
  can_git() {
    command -v git >/dev/null 2>&1 || return 1
    [ "$OS" != darwin ] || /usr/bin/xcode-select -p >/dev/null 2>&1
  }
  download_zip() {
    # 没有 git，或者 git 连不上 github.com：下载压缩包
    command -v curl >/dev/null 2>&1 || fail "找不到 curl，也没法下载。先装上 curl 再运行一次。"
    TMP="$(mktemp -d)"
    trap 'rm -rf "$TMP"' EXIT
    curl -fsSL "https://codeload.github.com/$REPO/tar.gz/refs/heads/$BRANCH" | tar -xz -C "$TMP" \
      || fail "下载失败，看看网络（上 GitHub 要开代理的话，先打开代理）。"
    SRC="$(find "$TMP" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
    [ -f "$SRC/serve.mjs" ] || fail "下载下来的东西不对。"
    copy_tree "$SRC" "$DIR"
    echo "  下载好了"
  }
  if [ -n "${VIBE_LEARNING_SOURCE:-}" ]; then
    mkdir -p "$DIR"
    copy_tree "$VIBE_LEARNING_SOURCE" "$DIR"
    echo "  从 $VIBE_LEARNING_SOURCE 复制好了"
  elif [ -d "$DIR/.git" ] && can_git; then
    git -C "$DIR" pull --ff-only --quiet || fail "$DIR 里的文件改过，没法自动更新。用 git 自己合并一下，或者删掉这个文件夹再装。"
    echo "  更新好了"
  elif [ ! -e "$DIR" ] && can_git; then
    if git clone --quiet --depth 1 -b "$BRANCH" "https://github.com/$REPO.git" "$DIR"; then
      echo "  下载好了"
    else
      echo "  git 连不上，改用压缩包"
      download_zip
    fi
  else
    download_zip
  fi

  # ---------- 3. Node ----------
  step "检查 Node"
  node_ok() { [ -x "$1" ] && [ "$("$1" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -ge 18 ]; }
  NODE=""
  # VIBE_LEARNING_NODE_DOWNLOAD=1：测试用，不管有没有 Node 都下载一份
  if [ -z "${VIBE_LEARNING_NODE_DOWNLOAD:-}" ]; then
    for n in "$DATA/_node/bin/node" "$(command -v node 2>/dev/null || true)" /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node; do
      if [ -z "$NODE" ] && [ -n "$n" ] && node_ok "$n"; then NODE="$n"; fi
    done
  fi
  if [ -z "$NODE" ]; then
    command -v curl >/dev/null 2>&1 || fail "没有合适的 Node，也没有 curl 可以下载。请自己安装 Node 18 以上再运行一次。"
    sha256() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}'; else shasum -a 256 "$1" | awk '{print $1}'; fi; }
    TMPN="$(mktemp -d)"
    got=""
    # 官方源连不上时，换国内的镜像（内容一样，下面会对校验码）
    for base in "https://nodejs.org/dist/latest-v$NODE_MAJOR.x" "https://npmmirror.com/mirrors/node/latest-v$NODE_MAJOR.x"; do
      echo "  没有合适的 Node，从 $(echo "$base" | cut -d/ -f3) 下载一份（只给 Vibe Learning 用）"
      sums="$(curl -fsSL --retry 3 --retry-delay 2 --retry-all-errors --max-time 60 "$base/SHASUMS256.txt")" || continue
      file="$(printf '%s\n' "$sums" | awk -v a="$OS-$ARCH.tar.gz" '$2 ~ a"$" {print $2; exit}')"
      want="$(printf '%s\n' "$sums" | awk -v f="$file" '$2 == f {print $1; exit}')"
      [ -n "$file" ] && [ -n "$want" ] || continue
      curl -fsSL --retry 3 --retry-delay 2 --retry-all-errors --max-time 900 -o "$TMPN/$file" "$base/$file" || continue
      [ "$(sha256 "$TMPN/$file")" = "$want" ] || { echo "  校验码对不上，换一个源"; continue; }
      got="$TMPN/$file"; break
    done
    [ -n "$got" ] || fail "Node 下载失败，看看网络。也可以自己从 https://nodejs.org 装好 Node，再运行一次。"
    rm -rf "$DATA/_node"; mkdir -p "$DATA/_node"
    tar -xzf "$got" -C "$DATA/_node" --strip-components 1
    rm -rf "$TMPN"
    NODE="$DATA/_node/bin/node"
    node_ok "$NODE" || fail "Node 装上了却运行不了：$NODE"
  fi
  echo "  用这个：${NODE}（$("$NODE" -v)）"

  # ---------- 4. 启动入口、快捷方式、打开 ----------
  step "做图标，打开首页"
  "$NODE" "$DIR/setup.mjs"
}

main "$@"
