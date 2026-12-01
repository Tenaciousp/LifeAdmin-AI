import subprocess
import unittest
from unittest.mock import call, patch

from smoke_apple_simulator import boot_simulator, prepare_bill_photo, select_ios_runtime


def runtime(version, available=True, identifier=None):
    return {
        "identifier": identifier or "com.apple.CoreSimulator.SimRuntime.iOS-" + version.replace(".", "-"),
        "version": version,
        "isAvailable": available,
    }


class AppleSimulatorRuntimeTests(unittest.TestCase):
    def test_prefers_known_stable_262_when_present(self):
        stable = runtime("26.2")
        self.assertIs(select_ios_runtime([runtime("27.0"), stable]), stable)

    def test_falls_forward_to_newest_available_ios_runtime(self):
        newest = runtime("27.0")
        self.assertIs(select_ios_runtime([runtime("26.5"), newest, runtime("28.0", False)]), newest)

    def test_same_version_prefers_runtime_with_wider_device_support(self):
        device_specific = runtime("27.2", identifier="com.apple.CoreSimulator.SimRuntime.iOS-27-2-iPhone19-4")
        device_specific["supportedDeviceTypes"] = [{"identifier": "iPhone-Duo"}]
        general = runtime("27.2", identifier="com.apple.CoreSimulator.SimRuntime.iOS-27-2")
        general["supportedDeviceTypes"] = [{"identifier": f"device-{number}"} for number in range(20)]
        self.assertIs(select_ios_runtime([general, device_specific]), general)

    def test_ignores_non_ios_and_unavailable_runtimes(self):
        ios = runtime("27.0")
        watch = runtime("27.0", identifier="com.apple.CoreSimulator.SimRuntime.watchOS-27-0")
        self.assertIs(select_ios_runtime([watch, runtime("28.0", False), ios]), ios)

    def test_reports_missing_ios_runtimes(self):
        with self.assertRaisesRegex(RuntimeError, "No available iOS simulator runtime"):
            select_ios_runtime([runtime("27.0", False)])


class AppleSimulatorBootTests(unittest.TestCase):
    @patch("smoke_apple_simulator.sim")
    def test_normal_boot_does_not_restart(self, sim):
        boot_simulator("device")
        self.assertEqual(sim.call_args_list, [
            call("boot", "device"),
            call("bootstatus", "device", "-b", timeout=300),
        ])

    @patch("smoke_apple_simulator.sim")
    def test_cold_boot_timeout_recovers_once_without_erasing_device(self, sim):
        sim.side_effect = ["", subprocess.TimeoutExpired("bootstatus", 300), "", "", ""]
        boot_simulator("device")
        self.assertEqual(sim.call_args_list, [
            call("boot", "device"),
            call("bootstatus", "device", "-b", timeout=300),
            call("shutdown", "device", timeout=120),
            call("boot", "device"),
            call("bootstatus", "device", "-b", timeout=300),
        ])

    @patch("smoke_apple_simulator.sim")
    def test_second_boot_timeout_remains_fatal(self, sim):
        timeout = subprocess.TimeoutExpired("bootstatus", 300)
        sim.side_effect = ["", timeout, "", "", timeout]
        with self.assertRaises(subprocess.TimeoutExpired):
            boot_simulator("device")
        self.assertEqual(sim.call_count, 5)

    @patch("smoke_apple_simulator.sim")
    def test_non_timeout_boot_error_is_not_retried(self, sim):
        sim.side_effect = ["", subprocess.CalledProcessError(1, "bootstatus")]
        with self.assertRaises(subprocess.CalledProcessError):
            boot_simulator("device")
        self.assertEqual(sim.call_count, 2)


class AppleSimulatorPhotosTests(unittest.TestCase):
    @patch("smoke_apple_simulator.sim")
    def test_photo_import_recovers_one_cold_start_timeout_without_erasing_records(self, sim):
        sim.side_effect = [subprocess.TimeoutExpired("launch", 120), "", "", "", "", "", ""]
        prepare_bill_photo("disposable-device", "synthetic-bill.png")
        self.assertEqual(sim.call_args_list, [
            call("launch", "disposable-device", "com.apple.mobileslideshow", timeout=120),
            call("shutdown", "disposable-device", timeout=120),
            call("boot", "disposable-device"),
            call("bootstatus", "disposable-device", "-b", timeout=300),
            call("launch", "disposable-device", "com.apple.mobileslideshow", timeout=120),
            call("addmedia", "disposable-device", "synthetic-bill.png"),
            call("terminate", "disposable-device", "com.apple.mobileslideshow"),
        ])

    @patch("smoke_apple_simulator.sim")
    def test_repeated_startup_timeout_is_fatal_before_import(self, sim):
        timeout = subprocess.TimeoutExpired("launch", 120)
        sim.side_effect = [timeout, "", "", "", timeout]
        with self.assertRaises(subprocess.TimeoutExpired):
            prepare_bill_photo("device", "bill.png")
        self.assertFalse(any(args.args[0] == "addmedia" for args in sim.call_args_list))

    @patch("smoke_apple_simulator.sim")
    def test_launch_errors_are_not_retried(self, sim):
        sim.side_effect = subprocess.CalledProcessError(1, "launch")
        with self.assertRaises(subprocess.CalledProcessError):
            prepare_bill_photo("device", "bill.png")
        self.assertEqual(sim.call_count, 1)

    @patch("smoke_apple_simulator.sim")
    def test_import_timeout_recovers_once_without_erasing_records(self, sim):
        sim.side_effect = ["", subprocess.TimeoutExpired("addmedia", 60), "", "", "", "", "", ""]
        prepare_bill_photo("device", "bill.png")
        self.assertEqual(sim.call_args_list, [
            call("launch", "device", "com.apple.mobileslideshow", timeout=120),
            call("addmedia", "device", "bill.png"),
            call("shutdown", "device", timeout=120),
            call("boot", "device"),
            call("bootstatus", "device", "-b", timeout=300),
            call("launch", "device", "com.apple.mobileslideshow", timeout=120),
            call("addmedia", "device", "bill.png"),
            call("terminate", "device", "com.apple.mobileslideshow"),
        ])

    @patch("smoke_apple_simulator.sim")
    def test_repeated_import_timeout_is_fatal(self, sim):
        timeout = subprocess.TimeoutExpired("addmedia", 60)
        sim.side_effect = ["", timeout, "", "", "", "", timeout]
        with self.assertRaises(subprocess.TimeoutExpired):
            prepare_bill_photo("device", "bill.png")
        self.assertEqual(sim.call_count, 7)

    @patch("smoke_apple_simulator.sim")
    def test_startup_and_import_share_one_retry_budget(self, sim):
        sim.side_effect = [subprocess.TimeoutExpired("launch", 120), "", "", "", "", subprocess.TimeoutExpired("addmedia", 60)]
        with self.assertRaises(subprocess.TimeoutExpired):
            prepare_bill_photo("device", "bill.png")
        self.assertEqual(sim.call_count, 6)

    @patch("smoke_apple_simulator.sim")
    def test_import_errors_are_not_retried(self, sim):
        sim.side_effect = ["", subprocess.CalledProcessError(1, "addmedia")]
        with self.assertRaises(subprocess.CalledProcessError):
            prepare_bill_photo("device", "bill.png")
        self.assertEqual(sim.call_count, 2)


if __name__ == "__main__":
    unittest.main()
