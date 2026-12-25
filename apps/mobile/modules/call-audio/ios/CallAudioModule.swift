import AVFoundation
import AVKit
import ExpoModulesCore
import UIKit

/// Where a call's sound can go and where it is, as the system says (`sound`, and `onSound` while something listens),
/// the screen that goes dark at the ear (`nearEar`), and the system's own list of outputs (`pickOutput`).
public class CallAudioModule: Module {
  private var routeChanges: NSObjectProtocol?
  private var picker: AVRoutePickerView?

  public func definition() -> ModuleDefinition {
    Name("CallAudio")

    Events("onSound")

    OnStartObserving {
      self.unwatch()
      self.routeChanges = NotificationCenter.default.addObserver(
        forName: AVAudioSession.routeChangeNotification, object: nil, queue: nil
      ) { [weak self] _ in
        guard let self else { return }
        self.sendEvent("onSound", self.sound())
      }
    }

    OnStopObserving {
      self.unwatch()
    }

    OnDestroy {
      self.unwatch()
      self.nearEar(false)
    }

    Function("sound") { () -> [String: Any] in
      return self.sound()
    }

    Function("nearEar") { (on: Bool) -> Void in
      self.nearEar(on)
    }

    Function("pickOutput") { () -> Void in
      DispatchQueue.main.async { self.pickOutput() }
    }
  }

  private func unwatch() {
    if let routeChanges {
      NotificationCenter.default.removeObserver(routeChanges)
    }
    routeChanges = nil
  }

  private func nearEar(_ on: Bool) {
    DispatchQueue.main.async { UIDevice.current.isProximityMonitoringEnabled = on }
  }

  private func sound() -> [String: Any] {
    let session = AVAudioSession.sharedInstance()
    let current = session.currentRoute.outputs
    // Only a phone has an earpiece.
    let own = UIDevice.current.userInterfaceIdiom == .phone ? ["earpiece", "speaker"] : ["speaker"]
    var outputs: [[String: Any]] = own.map { ["kind": $0] }
    // Headphones with no microphone are only in the route, a headset not in use only among the inputs.
    for port in current + (session.availableInputs ?? []) {
      let kind = Self.kind(port.portType)
      if ["earpiece", "speaker"].contains(kind) || port.portType == .builtInMic { continue }
      if outputs.contains(where: { $0["kind"] as? String == kind }) { continue }
      outputs.append(kind == "bluetooth" ? ["kind": kind, "name": port.portName] : ["kind": kind])
    }
    return ["outputs": outputs, "now": current.first.map { Self.kind($0.portType) } ?? "speaker"]
  }

  private static func kind(_ port: AVAudioSession.Port) -> String {
    switch port {
    case .builtInReceiver: return "earpiece"
    case .builtInSpeaker: return "speaker"
    case .headphones, .headsetMic, .usbAudio, .lineOut, .lineIn: return "headset"
    // Earbuds, a car, a screen: each goes by its own name.
    default: return "bluetooth"
    }
  }

  /// The system opens its list only from its own button. In the window, where an iPad's list needs a place to open from.
  private func pickOutput() {
    let windows = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }
    guard let window = windows.first else { return }
    let picker = self.picker ?? AVRoutePickerView()
    self.picker = picker
    picker.isHidden = true
    picker.frame = CGRect(x: window.bounds.midX, y: window.bounds.maxY - 120, width: 1, height: 1)
    window.addSubview(picker)
    for case let button as UIButton in picker.subviews {
      button.sendActions(for: .touchUpInside)
    }
  }
}
