// Small rules of the phone, run on the Mac without the app: apple/Tests/run-phone-logic.sh
import Foundation

@main struct PhoneLogicTests {
    static var failures = 0
    static func check(_ ok: Bool, _ what: String) {
        if !ok { failures += 1 }
        print(ok ? "ok   \(what)" : "FAIL \(what)")
    }

    static func main() {
        for lane in ["now", "check", "next", "done", "parked"] {
            let ids = boardWorkers(column: lane, taskIDs: ["1", "2", "3", "missing"],
                                   assignments: ["1": "a", "2": "a", "3": "owner", "4": "b"], crew: ["a", "b"])
            check(ids == (["now", "check"].contains(lane) ? ["a"] : []), "real assignments in " + lane)
        }
        let commands = [SlashCommand(name: "compact", about: "Make room", source: "built in"),
                        SlashCommand(name: "goal", about: "What the chat works towards", hint: "<goal>", source: "built in"),
                        SlashCommand(name: "review", about: "Look at the changes", hint: "[file]", source: "user")]
        check(Slash.query("/co") == "co" && Slash.query("/goal now") == nil && Slash.query("a /b") == nil, "only a lone first word opens the list")
        check(Slash.filter(commands, "g").first?.name == "goal", "a name that starts with it comes first")
        check(Slash.filter(commands, "changes").map(\.name) == ["review"], "else the help is searched")
        check(Slash.needsWords(commands[1]) && !Slash.needsWords(commands[2]) && !Slash.needsWords(commands[0]), "only a required hint waits for words")
        check(PhoneDrafts.worth(["new:1": "x", "a": "  ", "b": "half"]) == ["b": "half"], "only real half-written words are kept")
        exit(failures == 0 ? 0 : 1)
    }
}
