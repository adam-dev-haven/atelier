import AppKit

/// Draws the app icon: the black hole from the header (accretion disc, lensed arc,
/// photon ring) in bone on a grainy black plate. `Atelier --iconset <dir>` writes every size.
enum Icon {
    static func writeIconset(to path: String) -> Bool {
        let dir = URL(fileURLWithPath: path)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        for base in [16, 32, 128, 256, 512] {
            for scale in [1, 2] {
                let px = base * scale
                let name = scale == 1 ? "icon_\(base)x\(base).png" : "icon_\(base)x\(base)@2x.png"
                guard let png = render(px), (try? png.write(to: dir.appendingPathComponent(name))) != nil else { return false }
            }
        }
        return true
    }

    static func render(_ px: Int) -> Data? {
        guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: px, pixelsHigh: px, bitsPerSample: 8,
                                         samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
                                         bytesPerRow: 0, bitsPerPixel: 0),
              let ns = NSGraphicsContext(bitmapImageRep: rep) else { return nil }
        let c = ns.cgContext
        let s = CGFloat(px) / 1024
        c.scaleBy(x: s, y: s)

        // plate: the standard macOS icon grid, 824 square with rounded corners
        let plate = CGRect(x: 100, y: 100, width: 824, height: 824)
        let plateShape = CGPath(roundedRect: plate, cornerWidth: 185, cornerHeight: 185, transform: nil)
        c.saveGState()
        c.setShadow(offset: CGSize(width: 0, height: -12), blur: 28, color: CGColor(gray: 0, alpha: 0.5))
        c.addPath(plateShape)
        c.setFillColor(CGColor(gray: 0.03, alpha: 1))
        c.fillPath()
        c.restoreGState()

        c.saveGState()
        c.addPath(plateShape)
        c.clip()
        // faint glow behind the hole
        let glow = CGGradient(colorsSpace: CGColorSpaceCreateDeviceGray(),
                              colors: [CGColor(gray: 0.22, alpha: 1), CGColor(gray: 0.03, alpha: 1)] as CFArray, locations: [0, 1])!
        c.drawRadialGradient(glow, startCenter: CGPoint(x: 512, y: 520), startRadius: 0,
                             endCenter: CGPoint(x: 512, y: 520), endRadius: 430, options: [])

        let bone = CGColor(red: 0.91, green: 0.90, blue: 0.87, alpha: 1)
        let center = CGPoint(x: 512, y: 500)
        c.setStrokeColor(bone)

        // accretion disc, tilted: rings get brighter toward the hole
        let rings: [(CGFloat, CGFloat, CGFloat, CGFloat)] = [(380, 64, 0.30, 3), (320, 52, 0.45, 3.5), (262, 42, 0.65, 4.5), (212, 33, 0.9, 6)]
        func ring(_ rx: CGFloat, _ ry: CGFloat) {
            c.saveGState()
            c.translateBy(x: center.x, y: center.y)
            c.rotate(by: -0.07)
            c.strokeEllipse(in: CGRect(x: -rx, y: -ry, width: rx * 2, height: ry * 2))
            c.restoreGState()
        }
        for (rx, ry, a, w) in rings { c.setAlpha(a); c.setLineWidth(w); ring(rx, ry) }

        // the far side of the disc, bent over the top of the hole by its gravity
        c.setAlpha(0.85)
        c.setLineWidth(7)
        c.addArc(center: CGPoint(x: center.x, y: center.y + 6), radius: 148, startAngle: .pi * 0.06, endAngle: .pi * 0.94, clockwise: false)
        c.strokePath()
        c.setAlpha(0.35)
        c.setLineWidth(3)
        c.addArc(center: CGPoint(x: center.x, y: center.y + 6), radius: 176, startAngle: .pi * 0.1, endAngle: .pi * 0.9, clockwise: false)
        c.strokePath()

        // the hole, its photon ring, then the near side of the disc passing in front of it
        c.setAlpha(1)
        c.setFillColor(CGColor(gray: 0, alpha: 1))
        c.fillEllipse(in: CGRect(x: center.x - 112, y: center.y - 112, width: 224, height: 224))
        c.setLineWidth(5)
        c.strokeEllipse(in: CGRect(x: center.x - 116, y: center.y - 116, width: 232, height: 232))
        c.saveGState()
        c.clip(to: CGRect(x: 0, y: 0, width: 1024, height: center.y))
        c.setLineWidth(9)
        ring(212, 33)
        c.restoreGState()

        // grain
        var rng = SystemRandomNumberGenerator()
        for _ in 0..<9000 {
            let x = CGFloat.random(in: 100...924, using: &rng), y = CGFloat.random(in: 100...924, using: &rng)
            c.setFillColor(CGColor(gray: CGFloat.random(in: 0.5...1, using: &rng), alpha: CGFloat.random(in: 0.03...0.09, using: &rng)))
            c.fill(CGRect(x: x, y: y, width: 2.2, height: 2.2))
        }
        c.restoreGState()

        // hairline edge
        c.addPath(plateShape)
        c.setStrokeColor(CGColor(gray: 1, alpha: 0.12))
        c.setLineWidth(2)
        c.strokePath()

        ns.flushGraphics()
        return rep.representation(using: .png, properties: [:])
    }
}
