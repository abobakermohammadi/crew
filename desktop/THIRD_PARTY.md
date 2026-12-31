# Credits

Crew Desktop uses Apple system frameworks, SF Symbols and the Crew project's shared Swift sources, pixel sprites and app icon. No external packages, T3 Code or Orca source, artwork or fonts are bundled. The layout references informed the interface. Alfred uses the owner’s own artwork (Alfred.assets) and the shared Crew Alfred rig.

- Stop guard after sending and Escape twice: ideas from t3code (ComposerPrimaryActions.tsx) and Orca (use-native-chat-escape-stop.ts), both MIT. Written anew in desktop/Sources/Keys.swift.
- Question card (digits, own words) and plan card: ideas from Orca NativeChatQuestionCard.tsx and T3 Code ProposedPlanCard.tsx, both MIT. Written anew in desktop/Sources/Ask.swift.

Crew Browser uses the interaction ideas described in Crew's design notes for T3 Code (MIT,
picked elements and cursor feedback) and Orca (MIT, Grab mode and chat annotations).
The SwiftUI implementation is original. The server-side engine is credited in gateway/THIRD_PARTY.md.

- Service icons and brand colours in `apple/Shared/ServiceMarks.swift` (`desktop/Sources/ServiceMarks.swift`),
  `desktop/Sources/ServiceIcon.swift`, `apple/Phone/Clean/CleanPlugins.swift` and `web/plugins.mjs`:
  [simple-icons](https://github.com/simple-icons/simple-icons) (CC0 1.0 Universal). Services without an
  open-licence mark (Canva, Slack, Higgsfield) show their first letter in their brand colour.
