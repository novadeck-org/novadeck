#if canImport(UIKit)
import UIKit

/// The native side's colours, which are the shell's (apps/mobile/src/shell/shell.css), copied by
/// value, light and dark. A test compares them (apps/mobile/src/ios.test.ts).
enum Colours {
    static let paper = dynamic(light: 0xf5f3ee, dark: 0x1d1f23)
    static let ink = dynamic(light: 0x181816, dark: 0xe8e9ed)
    static let muted = dynamic(light: 0x5c5a55, dark: 0xa2a6af)
    static let strong = dynamic(light: 0x007a72, dark: 0x00e5d6)
    static let onStrong = dynamic(light: 0xffffff, dark: 0x04161a)

    private static func dynamic(light: Int, dark: Int) -> UIColor {
        UIColor { traits in solid(traits.userInterfaceStyle == .dark ? dark : light) }
    }

    private static func solid(_ rgb: Int) -> UIColor {
        UIColor(
            red: CGFloat((rgb >> 16) & 0xff) / 255,
            green: CGFloat((rgb >> 8) & 0xff) / 255,
            blue: CGFloat(rgb & 0xff) / 255,
            alpha: 1)
    }
}
#endif
