import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?
    private weak var rootVC: FolioViewController?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        let win = UIWindow(frame: UIScreen.main.bounds)
        let vc = FolioViewController()
        rootVC = vc
        win.rootViewController = vc
        win.makeKeyAndVisible()
        window = win

        if let openURL = launchOptions?[.url] as? URL {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) {
                vc.handleIncomingURL(openURL)
            }
        }
        return true
    }

    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        rootVC?.handleIncomingURL(url)
        return true
    }
}
