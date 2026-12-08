import Foundation
import UIKit
import PhotosUI
import AVFoundation
import Vision
import ImageIO
import UniformTypeIdentifiers
import Capacitor

@objc(LifeAdminBillPhotoPlugin)
public class LifeAdminBillPhotoPlugin: CAPPlugin, CAPBridgedPlugin, PHPickerViewControllerDelegate, UIImagePickerControllerDelegate, UINavigationControllerDelegate, UIAdaptivePresentationControllerDelegate {
    public let identifier = "LifeAdminBillPhotoPlugin"
    public let jsName = "LifeAdminBillPhoto"
    public let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "readBillPhoto", returnType: CAPPluginReturnPromise)]
    private weak var activePicker: UIViewController?
    private var pending: CAPPluginCall?
    private var token: UUID?

    @objc func readBillPhoto(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard self.pending == nil else { call.reject("Another bill photo is already open.", "busy"); return }
            guard let source = call.getString("source"), ["photos", "camera"].contains(source) else {
                call.reject("Choose Photos or Camera.", "invalid_source"); return
            }
            guard let controller = self.bridge?.viewController, controller.presentedViewController == nil else {
                call.reject("Close the open window and try again.", "unavailable"); return
            }
            self.pending = call
            self.token = UUID()
            if source == "photos" {
                var configuration = PHPickerConfiguration()
                configuration.preferredAssetRepresentationMode = .current
                configuration.filter = .images
                configuration.selectionLimit = 1
                let picker = PHPickerViewController(configuration: configuration)
                picker.delegate = self
                self.activePicker = picker
                controller.present(picker, animated: true)
                picker.presentationController?.delegate = self
            } else {
                guard UIImagePickerController.isSourceTypeAvailable(.camera) else {
                    self.finish(["status": "unavailable"]); return
                }
                let requestToken = self.token
                AVCaptureDevice.requestAccess(for: .video) { granted in
                    DispatchQueue.main.async {
                        guard self.token == requestToken else { return }
                        guard granted else { self.finish(["status": "denied"]); return }
                        let picker = UIImagePickerController()
                        picker.sourceType = .camera
                        picker.cameraCaptureMode = .photo
                        picker.delegate = self
                        self.activePicker = picker
                        controller.present(picker, animated: true)
                        picker.presentationController?.delegate = self
                    }
                }
            }
        }
    }

    public func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        guard presentationController.presentedViewController === activePicker else { return }
        activePicker = nil
        finish(["status": "cancelled"])
    }

    private func afterDismissal(of picker: UIViewController, perform: @escaping (UUID) -> Void) {
        guard picker === activePicker, let requestToken = token else { return }
        activePicker = nil
        picker.dismiss(animated: true) {
            guard self.token == requestToken else { return }
            perform(requestToken)
        }
    }

    public func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        afterDismissal(of: picker) { requestToken in
            guard let provider = results.first?.itemProvider else { self.finish(["status": "cancelled"]); return }
            self.readPhoto(provider, requestToken)
        }
    }

    private func readPhoto(_ provider: NSItemProvider, _ requestToken: UUID) {
        startTimeout(requestToken)
        // The picker owns this temporary URL. Downsample during its callback; do not copy or retain it.
        provider.loadFileRepresentation(forTypeIdentifier: UTType.image.identifier) { url, _ in
            guard let url,
                  let attributes = try? FileManager.default.attributesOfItem(atPath: url.path),
                  let size = attributes[.size] as? NSNumber, size.intValue <= 25 * 1024 * 1024,
                  let source = CGImageSourceCreateWithURL(url as CFURL, nil),
                  let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                    kCGImageSourceCreateThumbnailFromImageAlways: true,
                    kCGImageSourceCreateThumbnailWithTransform: true,
                    kCGImageSourceThumbnailMaxPixelSize: 3000
                  ] as CFDictionary) else {
                self.complete(["status": "unreadable"], requestToken); return
            }
            DispatchQueue.global(qos: .userInitiated).async {
                self.recognize(image, requestToken)
            }
        }
    }

    public func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
        afterDismissal(of: picker) { _ in self.finish(["status": "cancelled"]) }
    }

    public func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
        let image = info[.originalImage] as? UIImage
        afterDismissal(of: picker) { requestToken in
            guard let image else { self.finish(["status": "unreadable"]); return }
            self.readCameraImage(image, requestToken)
        }
    }

    private func readCameraImage(_ image: UIImage, _ requestToken: UUID) {
        startTimeout(requestToken)
        DispatchQueue.global(qos: .userInitiated).async {
            let ratio = min(1, 3000 / max(image.size.width, image.size.height))
            let size = CGSize(width: image.size.width * ratio, height: image.size.height * ratio)
            guard size.width > 0, size.height > 0 else { self.complete(["status": "unreadable"], requestToken); return }
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            // Drawing applies the camera orientation without saving to the photo library.
            let normalized = UIGraphicsImageRenderer(size: size, format: format).image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
            guard let cgImage = normalized.cgImage else { self.complete(["status": "unreadable"], requestToken); return }
            self.recognize(cgImage, requestToken)
        }
    }

    private func recognize(_ image: CGImage, _ requestToken: UUID?) {
        autoreleasepool {
            let request = VNRecognizeTextRequest()
            request.recognitionLevel = .accurate
            request.recognitionLanguages = ["en-GB"]
            request.usesLanguageCorrection = true
            do {
                try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
                let text = (request.results ?? []).compactMap { observation -> String? in
                    guard let candidate = observation.topCandidates(1).first, candidate.confidence >= 0.5 else { return nil }
                    return candidate.string
                }.joined(separator: "\n")
                guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                    complete(["status": "unreadable"], requestToken); return
                }
                // Never send the image, URL or raw text across the JavaScript bridge.
                complete(["status": "recognized", "fields": BillPhotoFields.extract(text)], requestToken)
            } catch { complete(["status": "unreadable"], requestToken) }
        }
    }

    private func startTimeout(_ requestToken: UUID?) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 60) {
            guard self.token == requestToken, self.pending != nil else { return }
            self.finish(["status": "unreadable"])
        }
    }
    private func complete(_ result: [String: Any], _ requestToken: UUID?) {
        DispatchQueue.main.async {
            guard self.token == requestToken else { return }
            self.finish(result)
        }
    }
    private func finish(_ result: [String: Any]) {
        let call = pending
        pending = nil
        token = nil
        call?.resolve(result)
    }
}
