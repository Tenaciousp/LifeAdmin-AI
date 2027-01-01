import Foundation
import CoreGraphics
import Vision

// Reads printed text on the device. Shared by the iOS plugin and the macOS CI check.
// Images, PDF pages and raw text stay inside this file; callers receive allowlisted fields only.
enum BillTextReader {
    enum Result { case recognized([String: String]), locked, unreadable }
    static let maximumFileBytes = 25 * 1024 * 1024
    private static let maximumPages: Int = 8
    private static let pageLength: CGFloat = 3000

    static func read(image: CGImage) -> Result {
        guard let boxes = try? textBoxes(in: image) else { return .unreadable }
        return fields(from: [boxes])
    }

    static func read(pdf url: URL) -> Result {
        guard let document = CGPDFDocument(url as CFURL) else { return .unreadable }
        guard document.isUnlocked || document.unlockWithPassword("") else { return .locked }
        guard document.numberOfPages > 0 else { return .unreadable }
        var pages: [[BillTextBox]] = []
        for number in 1...min(document.numberOfPages, maximumPages) {
            // One page image exists at a time.
            autoreleasepool {
                if let page = document.page(at: number), let image = render(page), let boxes = try? textBoxes(in: image) { pages.append(boxes) }
            }
        }
        return fields(from: pages)
    }

    private static func fields(from pages: [[BillTextBox]]) -> Result {
        let lines = pages.flatMap { $0.map(\.text) }
        guard lines.contains(where: { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }) else { return .unreadable }
        return .recognized(BillPhotoFields.extract(rows: pages.flatMap(BillPhotoFields.rows), lines: lines))
    }

    private static func textBoxes(in image: CGImage) throws -> [BillTextBox] {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.recognitionLanguages = ["en-GB"]
        request.usesLanguageCorrection = true
        try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
        let width = Double(image.width), height = Double(image.height)
        return (request.results ?? []).compactMap { observation -> BillTextBox? in
            guard let candidate = observation.topCandidates(1).first, candidate.confidence >= 0.5 else { return nil }
            // Vision measures from the bottom left in fractions; rows are measured from the top left in pixels.
            func point(_ value: CGPoint) -> (x: Double, y: Double) { (Double(value.x) * width, (1 - Double(value.y)) * height) }
            let top = point(observation.topLeft), bottom = point(observation.bottomLeft)
            let farTop = point(observation.topRight), farBottom = point(observation.bottomRight)
            let x = (top.x + bottom.x) / 2, y = (top.y + bottom.y) / 2
            let farX = (farTop.x + farBottom.x) / 2, farY = (farTop.y + farBottom.y) / 2
            return BillTextBox(text: candidate.string, x: x, y: y, height: abs(bottom.y - top.y), slope: farX > x ? (farY - y) / (farX - x) : 0)
        }
    }

    private static func render(_ page: CGPDFPage) -> CGImage? {
        let crop = page.getBoxRect(.cropBox)
        let sideways = page.rotationAngle % 180 != 0
        let size = sideways ? CGSize(width: crop.height, height: crop.width) : crop.size
        guard size.width > 0, size.height > 0 else { return nil }
        let scale = pageLength / max(size.width, size.height)
        guard let context = CGContext(data: nil, width: Int(size.width * scale), height: Int(size.height * scale), bitsPerComponent: 8, bytesPerRow: 0,
                                      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue),
              context.width > 0, context.height > 0 else { return nil }
        context.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: context.width, height: context.height))
        context.scaleBy(x: scale, y: scale)
        context.concatenate(page.getDrawingTransform(.cropBox, rect: CGRect(origin: .zero, size: size), rotate: 0, preserveAspectRatio: true))
        context.drawPDFPage(page)
        return context.makeImage()
    }
}
