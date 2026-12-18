#!/usr/bin/env bash
# Interactive build for Hajjaj.
#  1. pick a preset from presets/ (or make a new one, or build generic)
#  2. optionally set a new version
#  3. pick the platforms
# The chosen preset is copied to preset.json only for the build and removed
# afterwards. Preset builds get the preset name in their file names, so they
# do not overwrite the generic ones in dist/.
set -euo pipefail

cd "$(dirname "$(readlink -f "$0")")"
PRESETS=presets

bold() { printf '\033[1m%s\033[0m\n' "$*"; }
info() { printf '\033[36m%s\033[0m\n' "$*"; }
warn() { printf '\033[33m%s\033[0m\n' "$*"; }
die()  { printf '\033[31m%s\033[0m\n' "$*" >&2; exit 1; }

# ask "Question" default -> answer in $REPLY
ask() {
  local q=$1 def=${2-}
  if [[ -n $def ]]; then read -r -p "$q [$def]: " REPLY; REPLY=${REPLY:-$def}
  else read -r -p "$q: " REPLY; fi
}
# yesno "Question" y|n -> exit status
yesno() {
  local q=$1 def=$2 hint
  [[ $def == y ]] && hint="Y/n" || hint="y/N"
  while true; do
    read -r -p "$q [$hint]: " REPLY
    REPLY=${REPLY:-$def}
    case ${REPLY,,} in y|yes) return 0 ;; n|no) return 1 ;; esac
  done
}
# choose "Title" option... -> 1-based index in $CHOICE
choose() {
  local title=$1; shift
  local i=1
  bold "$title"
  for o in "$@"; do printf '  %d) %s\n' "$i" "$o"; i=$((i + 1)); done
  while true; do
    read -r -p "Choose 1-$#: " CHOICE
    [[ $CHOICE =~ ^[0-9]+$ ]] && (( CHOICE >= 1 && CHOICE <= $# )) && return 0
  done
}

command -v node >/dev/null || die "Node.js is not installed."
[[ -d node_modules ]] || { info "Installing dependencies…"; npm install; }

# ---- Preset ------------------------------------------------------------------
new_preset() {
  bold "New preset"
  local slug servers=() url name db
  while true; do
    ask "Preset name (used in file names, e.g. acme)"
    slug=$(printf '%s' "$REPLY" | tr '[:upper:]' '[:lower:]' | tr -cs 'a-z0-9' '-' | sed 's/^-//;s/-$//')
    [[ -n $slug ]] || continue
    if [[ -e $PRESETS/$slug.json ]] && ! yesno "$PRESETS/$slug.json exists. Overwrite?" n; then continue; fi
    break
  done

  while true; do
    echo
    bold "Server $(( ${#servers[@]} + 1 ))"
    while true; do
      ask "Server address (e.g. https://erp.example.com)"
      url=$(node -e '
        let s = process.argv[1].trim();
        if (!/^https?:\/\//i.test(s)) s = "https://" + s;
        try { const u = new URL(s); if (!u.hostname) throw 0; console.log(u.origin); } catch { process.exit(1); }
      ' "$REPLY") && break
      warn "That is not a valid address."
    done
    ask "Display name" "$(node -e 'console.log(new URL(process.argv[1]).hostname)' "$url")"; name=$REPLY
    ask "Database (empty for single-database servers)" ""; db=$REPLY
    servers+=("$name"$'\t'"$url"$'\t'"$db")
    yesno "Add another server?" n || break
  done

  echo
  local locked=false frameless=true tab=top tray=true
  yesno "Lock these servers (users cannot edit or remove them)?" y && locked=true
  yesno "Hide the system title bar?" y || frameless=false
  choose "Server tab bar position" "Top — logo and name" "Left — icons only" "Right — icons only"
  tab=$(sed -n "${CHOICE}p" <<< $'top\nleft\nright')
  yesno "Keep running in the tray when the window is closed?" y || tray=false

  mkdir -p "$PRESETS"
  printf '%s\n' "${servers[@]}" | LOCKED=$locked FRAMELESS=$frameless TAB=$tab TRAY=$tray \
    node -e '
      const lines = require("fs").readFileSync(0, "utf8").split("\n").filter(Boolean);
      const preset = {
        locked: process.env.LOCKED === "true",
        profiles: lines.map((l) => { const [name, serverUrl, database] = l.split("\t"); return { name, serverUrl, database }; }),
        frameless: process.env.FRAMELESS === "true",
        tabPosition: process.env.TAB,
        closeToTray: process.env.TRAY === "true",
      };
      require("fs").writeFileSync(process.argv[1], JSON.stringify(preset, null, 2) + "\n");
    ' "$PRESETS/$slug.json"
  info "Saved $PRESETS/$slug.json"
  PRESET_FILE=$PRESETS/$slug.json
}

PRESET_FILE=""
mapfile -t existing < <(ls "$PRESETS"/*.json 2>/dev/null || true)
options=("Generic build (no preset)")
for f in "${existing[@]}"; do options+=("Preset: $(basename "$f" .json)"); done
options+=("Create a new preset…")
choose "Which build?" "${options[@]}"
if (( CHOICE == 1 )); then PRESET_FILE=""
elif (( CHOICE == ${#options[@]} )); then echo; new_preset
else PRESET_FILE=${existing[CHOICE - 2]}
fi

if [[ -n $PRESET_FILE ]]; then
  node -e 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))' "$PRESET_FILE" \
    || die "$PRESET_FILE is not valid JSON."
  echo; bold "Preset $PRESET_FILE:"; cat "$PRESET_FILE"
fi

# ---- Version -----------------------------------------------------------------
echo
current=$(node -p 'require("./package.json").version')
ask "Version" "$current"
if [[ $REPLY != "$current" ]]; then
  [[ $REPLY =~ ^[0-9]+\.[0-9]+\.[0-9]+([-.+][0-9A-Za-z.-]+)?$ ]] || die "Not a version number: $REPLY"
  npm version "$REPLY" --no-git-tag-version >/dev/null
  info "Version set to $REPLY (package.json changed: commit it when you are happy)."
fi
version=$(node -p 'require("./package.json").version')

# ---- Platform ----------------------------------------------------------------
echo
choose "Platform" \
  "Linux AppImage" \
  "Windows portable .exe + zip" \
  "Linux + Windows" \
  "Windows installer (NSIS, needs Wine on Linux)"
case $CHOICE in
  1) targets=(--linux AppImage) ;;
  2) targets=(--win portable zip --x64) ;;
  3) targets=(--linux AppImage --win portable zip --x64) ;;
  4) targets=(--win nsis --x64) ;;
esac

# ---- Build -------------------------------------------------------------------
names=()
backup=""
cleanup() {
  rm -f preset.json
  [[ -n $backup ]] && mv "$backup" preset.json
  return 0
}
trap cleanup EXIT

if [[ -e preset.json ]]; then
  backup=$(mktemp preset.json.bak.XXXX)
  mv preset.json "$backup"
  warn "Set aside an existing preset.json; it is put back after the build."
fi

if [[ -n $PRESET_FILE ]]; then
  cp "$PRESET_FILE" preset.json
  tag=$(basename "$PRESET_FILE" .json)
  names=(
    -c.artifactName="\${productName}-\${version}-$tag-\${arch}.\${ext}"
    -c.portable.artifactName="\${productName}-Portable-\${version}-$tag.\${ext}"
    -c.nsis.artifactName="\${productName}-Setup-\${version}-$tag.\${ext}"
  )
fi

echo
info "Building Hajjaj $version${PRESET_FILE:+ with preset $(basename "$PRESET_FILE" .json)}…"
start=$(date +%s)
npx electron-builder "${targets[@]}" "${names[@]}"

echo
bold "Done in $(( $(date +%s) - start ))s. New files in dist/:"
find dist -maxdepth 1 -type f \( -name '*.AppImage' -o -name '*.exe' -o -name '*.zip' \) -newermt "@$start" \
  -printf '  %f  (%s bytes)\n' | sort

# ---- Commit and push the version change ---------------------------------------
# Only package.json / package-lock.json, and only when the version changed.
if git rev-parse --git-dir >/dev/null 2>&1 && ! git diff --quiet HEAD -- package.json package-lock.json; then
  echo
  info "Committing and pushing version $version…"
  git commit -q -m "Release v$version" -- package.json package-lock.json
  branch=$(git rev-parse --abbrev-ref HEAD)
  if git push -q origin "$branch"; then
    info "Pushed v$version to origin/$branch."
  else
    warn "Push failed. The commit is saved locally; run: git push origin $branch"
  fi
fi
