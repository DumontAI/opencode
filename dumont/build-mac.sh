#!/usr/bin/env bash
# Build, sign and notarise the Dumont Code macOS DMG.
#
#   ./dumont/build-mac.sh [--arm64|--x64|--universal]   (default: --arm64)
#
# Releases are built by .github/workflows/dumont-desktop-release.yml on a macOS
# runner (see dumont/README.md, "Release"). Running it on a Mac by hand needs:
#   - the Developer ID identity in a keychain on the search list
#   - an App Store Connect API key: APPLE_API_KEY (path), APPLE_API_KEY_ID and
#     APPLE_API_ISSUER, defaulting to ~/.appstore/AuthKey_3424F65JAW.p8
#   - bun on PATH
#
# DUMONT_UNSIGNED=1 builds without signing or notarising, ONLY to rehearse the
# pipeline (CI dry run). publish-mac.sh refuses such a build.
#
# Do NOT add NO_CODESIGN=1 or CSC_IDENTITY_AUTO_DISCOVERY=false for a real
# release: that path strips hardenedRuntime and entitlements and notarisation
# rejects the result.
set -euo pipefail

# Accepts several arch flags. Build every arch you intend to ship in ONE
# invocation: electron-builder regenerates latest-mac.yml per run, so building
# arm64 and x64 separately leaves the updater feed describing only whichever ran
# last, and the other arch silently never sees an update.
archs=("$@")
[ ${#archs[@]} -eq 0 ] && archs=(--arm64)
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

export PATH="$HOME/.bun/bin:/opt/homebrew/bin:$PATH"
export OPENCODE_CHANNEL=prod

# electron-builder rejects the "Developer ID Application:" prefix and tells you
# to remove it; the team name alone is what it wants.
if [ -n "${DUMONT_UNSIGNED:-}" ]; then
  echo "==> DUMONT_UNSIGNED=1: rehearsal build, NOT signed or notarised, not publishable"
  export CSC_IDENTITY_AUTO_DISCOVERY=false
  unset CSC_NAME APPLE_API_KEY APPLE_API_KEY_ID APPLE_API_ISSUER
else
  export CSC_NAME="Dumont Pty Ltd (5VQ28Z7532)"

  # notarytool authenticates with an App Store Connect API key of the team, so
  # there is no app-specific password anywhere. CI passes its own key.
  export APPLE_API_KEY="${APPLE_API_KEY:-$HOME/.appstore/AuthKey_3424F65JAW.p8}"
  export APPLE_API_KEY_ID="${APPLE_API_KEY_ID:-3424F65JAW}"
  export APPLE_API_ISSUER="${APPLE_API_ISSUER:-afa25cf9-df72-497d-a918-e32d2043982c}"
  [ -f "$APPLE_API_KEY" ] || { echo "App Store Connect key not found: $APPLE_API_KEY" >&2; exit 1; }
fi

cd "$root/packages/desktop"

# bun installs only the native prebuilts matching THIS machine, so an x64 or
# universal build on Apple silicon would otherwise package arm64 binaries into an
# x64 app: signed, notarised, and dead on launch with no log and no crash report.
case "${archs[*]}" in
  *x64*|*universal*) "$root/dumont/tools/fetch-x64-natives.sh" ;;
esac

echo "==> prebuild (icons, metainfo, CLI bundle)"
bun run prebuild

# One electron-vite run PER ARCH. Upstream's node-pty-narrower plugin bakes the
# target arch into the main bundle, so a single shared bundle cannot serve both:
# the x64 app would import node-pty-darwin-arm64 and die on launch. See
# dumont/README.md, "The x64 build that signs, notarises and does not run".
feeds=()
for a in "${archs[@]}"; do
  node_arch="${a#--}"
  echo
  echo "==> bundle for $node_arch"
  DUMONT_TARGET_ARCH="$node_arch" bun run build

  echo "==> package, sign, notarise ($node_arch)"
  npx electron-builder --mac dmg zip "$a" \
    --config electron-builder.config.ts \
    --publish=never

  # electron-builder rewrites latest-mac.yml every run, so keep each arch's copy
  # and merge them once at the end.
  cp dist/latest-mac.yml "dist/latest-mac.$node_arch.yml"
  feeds+=("dist/latest-mac.$node_arch.yml")
done

if [ ${#feeds[@]} -gt 1 ]; then
  echo
  echo "==> merge the per-arch updater feeds"
  bun "$root/dumont/tools/merge-latest-mac.ts" "${feeds[@]}"
fi

echo "==> every packaged .node must match its app's arch"
"$root/dumont/tools/check-native-archs.sh"

if [ -z "${DUMONT_UNSIGNED:-}" ]; then
  # The app is signed and notarised; the ticket is stapled to the DMG, not the
  # app, and spctl rejects the (unsigned) DMG itself. See README "Verifying".
  echo "==> signature and Gatekeeper per app, stapled ticket per DMG"
  apps=(dist/mac*/"Dumont Code.app")
  [ ${#apps[@]} -eq ${#archs[@]} ] || { echo "expected ${#archs[@]} apps, found ${#apps[@]}" >&2; exit 1; }
  for app in "${apps[@]}"; do
    codesign --verify --deep --strict "$app"
    spctl --assess --type execute -vv "$app"
  done
  for dmg in dist/*.dmg; do
    xcrun stapler validate "$dmg"
  done
fi

# Proof for publish-mac.sh, which may run on a machine without lipo/codesign (it
# only uploads): the checks above passed for exactly these files.
{
  echo "signed: $([ -n "${DUMONT_UNSIGNED:-}" ] && echo no || echo yes)"
  (cd dist && shasum -a 256 *.dmg *.zip latest-mac.yml)
} >dist/release-checks.txt

echo
echo "==> artefacts"
ls -la dist/*.dmg dist/*.zip dist/latest-mac.yml 2>/dev/null || true
