# Check computer use on a signed Mac

Run this before shipping a macOS build with computer use. Use a disposable Mac account
with no personal information on screen and no previous grants for Novadeck. Quit other
copies of the app. A screenshot goes to the agent you approve.

1. With a Developer ID Application certificate already in the build account's keychain,
   build the universal app locally from the repository root. This skips notarization and
   publishing. Copy the complete app to the test account if you built elsewhere.

   ```sh
   pnpm install --frozen-lockfile
   NOVADECK_RELAY_UNIVERSAL=1 NOVADECK_COMPUTER_USE_BUNDLE=1 \
     pnpm exec turbo run build --filter=@novadeck/desktop
   pnpm --dir apps/desktop exec electron-builder --mac --universal --dir \
     --publish never -c.mac.notarize=false -c.forceCodeSigning=true
   app="$PWD/apps/desktop/release/mac-universal/novadeck.app"
   codesign --verify --deep --strict --verbose=2 "$app"
   node apps/desktop/scripts/mac-computer-check.mjs "$app"
   ```

2. Open that app in Finder. In a plain Novadeck terminal run the following check.
   Expect `false false`. It only checks access.

   ```sh
   swift -e 'import CoreGraphics; print(CGPreflightPostEventAccess(), CGPreflightScreenCaptureAccess())'
   ```

3. In Preferences → About, turn on Experimental builds. In Preferences → Experimental,
   turn on Computer use. Ask a connected agent to take one screenshot with
   `computer`. Approve that session. In System Settings → Privacy & Security, grant
   Accessibility and Screen Recording **only to Novadeck Computer Use**. Stop if either
   prompt names Novadeck, a terminal or another app. Retry after each grant and relaunch
   if prompted. Confirm the agent can see a harmless marker on the primary display.
4. Repeat step 2 in a new Novadeck terminal. Both results must still be false.
   Repeat the Node check from step 1 in that terminal. All three launches must still
   fail without a prompt.
5. In a disposable project, have the approved agent switch views, type into an unsent
   draft, scroll and drop plain text in Novadeck. Each action should reach the page.
   After that turn ends and the agent releases the desktop, have a second test agent
   request computer use. Leave its request pending. The first agent's click on
   **Allow** and its Enter key with **Allow** focused must each leave the request
   unanswered. Decline it yourself.
6. In TextEdit, time five identical agent clicks in a blank document with Novadeck
   visible beside it. Repeat with TextEdit fully covering Novadeck, then with Novadeck
   minimized. Keep TextEdit in front and use the same point in all three runs. Compare
   the median action times. Covered and minimized should take about as long as visible.
   Record the three times and any timeout. Revoke the helper's grants when done.

The signed launcher checks the Electron parent on both pipes. Launch Services starts
`Novadeck Computer Use.app`. Both sides check the other's signing identifier and team
on a private socket. A private, read-only system query checks responsibility before
the helper requests either grant. If it is unavailable or points elsewhere, computer
use stops. A signature check alone cannot show which app macOS will give access to.
