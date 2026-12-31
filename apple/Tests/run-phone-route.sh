#!/bin/sh
# Builds the iPhone's sending route with the shared code for the Mac and runs its tests.
set -e
cd "$(dirname "$0")/.."
out="${TMPDIR:-/tmp}/phone-route-tests"
xcrun swiftc -swift-version 5 -parse-as-library -o "$out" \
  Shared/Outgoing.swift Shared/Models.swift Shared/GatewayClient.swift Shared/GatewayClient+Projects.swift \
  Shared/GatewayClient+Work.swift Shared/PairingStore.swift \
  Phone/Clean/CleanRoute.swift Tests/PhoneRouteTests.swift
"$out"
