import Foundation
import GameController

// Run in a separate process so the check exercises the public game API.
setvbuf(stdout, nil, _IOLBF, 0)
GCController.shouldMonitorBackgroundEvents = true
FileHandle.standardOutput.write(Data("读取 GameController\n".utf8))
let deadline = Date().addingTimeInterval(8)
var previous = [String]()
while Date() < deadline {
    RunLoop.current.run(until: Date().addingTimeInterval(0.02))
    let states = GCController.controllers().map { controller -> String in
        let name = String(describing: ObjectIdentifier(controller))
        guard let pad = controller.extendedGamepad else { return name + " no extendedGamepad" }
        let axes = [pad.leftThumbstick, pad.rightThumbstick].flatMap {
            [Int(($0.xAxis.value * 100).rounded()), Int(($0.yAxis.value * 100).rounded())]
        }
        let triggers = [pad.leftTrigger, pad.rightTrigger].map { Int(($0.value * 100).rounded()) }
        let buttons: [GCControllerButtonInput?] = [
            pad.leftShoulder, pad.buttonX, pad.buttonY, pad.buttonB, pad.buttonA, pad.rightShoulder,
            pad.leftThumbstickButton, pad.rightThumbstickButton, pad.buttonOptions, pad.buttonMenu
        ]
        let hat = [pad.dpad.up, pad.dpad.down, pad.dpad.left, pad.dpad.right]
        let bits = buttons.map { $0?.isPressed == true ? "1" : "0" }.joined()
        let directions = hat.map { $0.isPressed ? "1" : "0" }.joined()
        return "\(name) \(axes + triggers) \(bits) \(directions)"
    }
    if states != previous {
        print(states)
        previous = states
    }
}
print("检查结束，当前设备数", GCController.controllers().count)
