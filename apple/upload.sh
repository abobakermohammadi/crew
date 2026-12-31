#!/bin/zsh
# Uploads the signed build kept in ~/.crew/builds to the owner's own TestFlight (internal testing only).
# Needs the owner's sign-in once: Xcode, Settings, Accounts.
B=~/.crew/builds; O=$(mktemp -d)
xcodebuild -exportArchive -archivePath $B/Crew.xcarchive -exportOptionsPlist $B/upload.plist -exportPath $O -allowProvisioningUpdates > $B/upload.log 2>&1
if grep -q "EXPORT SUCCEEDED" $B/upload.log; then echo "Uploaded. TestFlight shows it after Apple has looked it over, usually some minutes."
else echo "Not uploaded:"; grep -E "error:|required" $B/upload.log | sort -u; fi
rm -rf $O
