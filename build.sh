#!/usr/bin/env bash
# Interactive build for Hajjaj-Odoo-Desktop.
#  1. pick a preset from presets/ (or make a new one, or build generic)
#  2. set the version automatically (patch bump when the code changed since
#     the last release; VERSION=x.y.z ./build.sh to choose it yourself)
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
# Automatic: if the app changed since the last release (the commit that set the
# current version), bump the patch number; otherwise rebuild the current
# version. Version files, docs and this script do not count. VERSION=x.y.z overrides.
echo
not_app=(':!package.json' ':!package-lock.json' ':!build.sh' ':!docs' ':!*.md' ':!presets')
current=$(node -p 'require("./package.json").version')
next=$current
reason="no changes since v$current"
if [[ -n ${VERSION-} ]]; then
  next=${VERSION#v}
  reason="set by VERSION"
elif git rev-parse --git-dir >/dev/null 2>&1; then
  base=$(git log -1 --format=%H --grep="^Release v${current//./\\.}\$" 2>/dev/null || true)
  [[ -n $base ]] || base=$(git log -1 --format=%H -G'"version"' -- package.json 2>/dev/null || true)
  if [[ -z $base ]]; then
    changed=1
  else
    changed=$(git rev-list --count "$base..HEAD" -- . "${not_app[@]}")
    git diff --quiet HEAD -- . "${not_app[@]}" || changed=$((changed + 1))
  fi
  if (( changed > 0 )); then
    next=$(node -p 'const [a, b, c] = process.argv[1].split(/[-+]/)[0].split(".").map(Number); `${a}.${b}.${c + 1}`' "$current")
    reason="changes since v$current"
  fi
fi
if [[ $next != "$current" ]]; then
  [[ $next =~ ^[0-9]+\.[0-9]+\.[0-9]+([-.+][0-9A-Za-z.-]+)?$ ]] || die "Not a version number: $next"
  npm version "$next" --no-git-tag-version >/dev/null
  info "Version $current -> $next ($reason)."
else
  info "Version $current ($reason)."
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
info "Building Hajjaj-Odoo-Desktop $version${PRESET_FILE:+ with preset $(basename "$PRESET_FILE" .json)}…"
start=$(date +%s)
npx electron-builder "${targets[@]}" "${names[@]}"

echo
bold "Done in $(( $(date +%s) - start ))s. New files in dist/:"
find dist -maxdepth 1 -type f \( -name '*.AppImage' -o -name '*.exe' -o -name '*.zip' \) -newermt "@$start" \
  -printf '  %f  (%s bytes)\n' | sort

# ---- Commit and push the version change ---------------------------------------
# Only package.json / package-lock.json, and only when the version changed.
# The new version is then tagged, which publishes it as a release.
if git rev-parse --git-dir >/dev/null 2>&1 && ! git diff --quiet HEAD -- package.json package-lock.json; then
  echo
  info "Committing and pushing version $version…"
  git commit -q -m "Release v$version" -- package.json package-lock.json
  branch=$(git rev-parse --abbrev-ref HEAD)
  if git push -q origin "$branch"; then
    info "Pushed v$version to origin/$branch."
    # The tag starts the Release workflow, which publishes to installed apps.
    # It builds what is committed, so hold it back if the app has other changes.
    if [[ -n $(git status --porcelain -- . "${not_app[@]}") ]]; then
      warn "Not releasing: there are uncommitted app changes. Commit and push them, then run:"
      warn "  git tag v$version && git push origin v$version"
    elif git tag "v$version" && git push -q origin "v$version"; then
      info "Pushed tag v$version: GitHub is building the release."
    else
      warn "Could not push the tag v$version, so nothing was released."
    fi
  else
    warn "Push failed. The commit is saved locally; run: git push origin $branch"
  fi
fi
